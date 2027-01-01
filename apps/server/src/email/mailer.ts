import type { Readable } from 'node:stream';
import { createTransport } from 'nodemailer';
import { EMAIL_ADDRESS, type EmailFailure, type EmailSettingsDto } from '@mediarr/shared';

/** One message over SMTP (issue #442). Knows nothing of settings or books. */

export interface EmailMessage {
  /** One address. */
  to: string;
  subject: string;
  text: string;
  attachment?: {
    filename: string;
    contentType: string;
    /** In bytes; `content` has to be exactly as long. */
    size: number;
    content: Readable;
  };
}

/** Carries static codes only: what a mail server says can hold addresses and names. */
export class EmailError extends Error {
  constructor(
    readonly code: EmailFailure,
    /** Whether the same message may well go out a little later. */
    readonly isTemporary = false,
  ) {
    super(code);
    this.name = 'EmailError';
  }
}

export interface MailServer extends Omit<EmailSettingsDto, 'maxAttachmentMb'> {
  /** Null without a username. */
  password: string | null;
}

const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 120_000 };

/** Headers, text and the lines between the parts. */
const MESSAGE_OVERHEAD_BYTES = 4096;

/** Attachments travel as base64 in lines of 76 characters. */
function messageSize({ text, attachment }: EmailMessage): number {
  const encoded = Math.ceil((attachment?.size ?? 0) / 3) * 4;
  return encoded + Math.ceil(encoded / 76) * 2 + Buffer.byteLength(text) + MESSAGE_OVERHEAD_BYTES;
}

/**
 * Plain text in one line. A title comes from a file or the internet, and a line
 * break in it must not start a header of its own.
 */
export function oneLine(text: string, maxLength = 200): string {
  const clean = text.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return [...clean].slice(0, maxLength).join('').trim();
}

interface SmtpError {
  code?: unknown;
  command?: unknown;
  responseCode?: unknown;
  message?: unknown;
}

/** SMTP answers from 400 to 499 mean "try again later". */
function toEmailError(error: unknown): EmailError {
  if (error instanceof EmailError) return error;
  const { code, command, responseCode, message } = (error ?? {}) as SmtpError;
  const answer = typeof responseCode === 'number' ? responseCode : null;
  const isTemporary = answer !== null && answer >= 400 && answer < 500;
  const isSizeError = typeof message === 'string' && message.startsWith('Message size larger');
  // 552 is "too much mail data", but also a full mailbox, which RCPT TO answers.
  if (isSizeError || (answer === 552 && command !== 'RCPT TO')) return new EmailError('too_large');
  switch (code) {
    case 'EDNS':
    case 'ECONNECTION':
    case 'ESOCKET':
      return new EmailError('unreachable', true);
    case 'ETIMEDOUT':
      return new EmailError('timeout', true);
    case 'ETLS':
      return new EmailError('encryption_failed');
    case 'EAUTH':
    case 'ENOAUTH':
      return new EmailError('sign_in_failed', isTemporary);
    case 'EENVELOPE':
      if (command === 'MAIL FROM') return new EmailError('sender_refused', isTemporary);
      if (command === 'RCPT TO') return new EmailError('recipient_refused', isTemporary);
      return new EmailError('refused', isTemporary);
    case 'EMESSAGE':
      return new EmailError('refused', isTemporary);
    default:
      return new EmailError('failed');
  }
}

/** Certificate errors reach us as socket errors; only their own code tells them apart. */
function isCertificateError(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; depth += 1) {
    const { code, originalCode, cause } = current as Error & { code?: string; originalCode?: string };
    if ([code, originalCode].some((value) => /CERT|SELF_SIGNED|^ERR_(TLS|SSL)_|^EPROTO$/.test(value ?? ''))) {
      return true;
    }
    current = cause;
  }
  return false;
}

/** Resolves once the mail server took the message; rejects with an EmailError. */
export async function sendEmail(server: MailServer, message: EmailMessage): Promise<void> {
  // The library would read several addresses from one text.
  if (!EMAIL_ADDRESS.safeParse(message.to).success) throw new EmailError('recipient_refused');
  const transport = createTransport({
    ...TIMEOUTS,
    host: server.host,
    port: server.port,
    secure: server.encryption === 'tls',
    requireTLS: server.encryption === 'starttls',
    // Chosen on purpose, so a server's half-working offer must not stop it.
    ignoreTLS: server.encryption === 'none',
    auth:
      server.username === null ? undefined : { user: server.username, pass: server.password ?? '' },
    // The message only ever holds what it was given.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const { attachment } = message;
  // Nobody listens to it once the sending ended early.
  attachment?.content.on('error', () => undefined);
  try {
    await transport.sendMail({
      from: { name: 'Mediarr', address: server.sender },
      to: { name: '', address: message.to },
      // With the size, a mail server can refuse the message before it is sent.
      envelope: { from: server.sender, to: [message.to], size: messageSize(message) },
      subject: oneLine(message.subject),
      text: message.text,
      attachments: attachment && [
        {
          filename: attachment.filename,
          contentType: attachment.contentType,
          content: attachment.content,
        },
      ],
    });
  } catch (error) {
    throw isCertificateError(error) ? new EmailError('encryption_failed') : toEmailError(error);
  } finally {
    attachment?.content.destroy();
    transport.close();
  }
}
