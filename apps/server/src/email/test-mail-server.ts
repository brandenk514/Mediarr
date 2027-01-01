import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';

/** A mail server on this computer, for tests: nothing leaves it. */
export interface TestMailServer {
  port: number;
  /** What it took, as it came over the line. */
  messages: { from: string; to: string[]; user: string | null; secure: boolean; raw: string }[];
  close(): Promise<void>;
}

export const MAIL_PASSWORD = 'correct horse battery';

function smtpError(responseCode: number, text: string): Error {
  return Object.assign(new Error(text), { responseCode });
}

export async function startMailServer(
  options: SMTPServerOptions & {
    /** What it answers to a sender, a recipient or a whole message. */
    refuse?: { at: 'from' | 'to' | 'data'; code: number };
  } = {},
): Promise<TestMailServer> {
  const { refuse, ...rest } = options;
  const messages: TestMailServer['messages'] = [];
  const answer = (at: 'from' | 'to' | 'data') =>
    refuse?.at === at ? smtpError(refuse.code, 'No, secret@example.com') : null;
  const server = new SMTPServer({
    authOptional: true,
    allowInsecureAuth: true,
    disabledCommands: ['STARTTLS'],
    logger: false,
    onAuth: ({ username, password }, _session, done) =>
      password === MAIL_PASSWORD
        ? done(null, { user: username })
        : done(smtpError(535, 'Wrong password')),
    onMailFrom: (_address, _session, done) => done(answer('from')),
    onRcptTo: (_address, _session, done) => done(answer('to')),
    onData(stream, session, done) {
      const parts: Buffer[] = [];
      stream.on('data', (part: Buffer) => parts.push(part));
      stream.on('end', () => {
        const error = answer('data');
        if (error === null) {
          const { mailFrom, rcptTo } = session.envelope;
          messages.push({
            from: mailFrom === false ? '' : mailFrom.address,
            to: rcptTo.map(({ address }) => address),
            user: typeof session.user === 'string' ? session.user : null,
            secure: session.secure,
            raw: Buffer.concat(parts).toString('latin1'),
          });
        }
        done(error);
      });
    },
    ...rest,
  });
  // A client that leaves, as in a test about certificates.
  server.on('error', () => undefined);
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.server.address() as AddressInfo).port,
    messages,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** One that nobody trusts. */
export function selfSignedCertificate(): { key: string; cert: string } {
  const folder = mkdtempSync(join(tmpdir(), 'mediarr-cert-'));
  /* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */
  try {
    const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')];
    execFileSync(
      'openssl',
      // prettier-ignore
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', key, '-out', cert],
      { stdio: 'ignore' },
    );
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  /* eslint-enable security/detect-non-literal-fs-filename */
}
