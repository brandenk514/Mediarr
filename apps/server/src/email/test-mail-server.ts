import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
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

/**
 * One that answers as `answer` says: with a text, or by hanging up. `.` stands for
 * the end of a message. Without an answer it stays silent.
 */
export async function startScriptedServer(
  answer: (line: string) => string | 'hang up' | null,
): Promise<{ port: number; lines: string[]; close(): Promise<void> }> {
  const lines: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    let isBody = false;
    let rest = '';
    const respond = (line: string) => {
      lines.push(line);
      const text = answer(line);
      if (text === 'hang up') socket.destroy();
      else if (text !== null) socket.write(`${text}\r\n`);
      isBody = text?.startsWith('354') ?? false;
    };
    respond('');
    socket.on('data', (data) => {
      rest += data.toString('latin1');
      for (let end = rest.indexOf('\r\n'); end !== -1; end = rest.indexOf('\r\n')) {
        const line = rest.slice(0, end);
        rest = rest.slice(end + 2);
        if (!isBody || line === '.') respond(line);
      }
    });
  });
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    lines,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

/** What a server says that takes everything. */
export function friendlyAnswer(line: string): string {
  if (line === '') return '220 hello';
  return line === 'DATA' ? '354 go on' : '250 fine';
}

/** One that nobody trusts: signed by itself, or by a CA that the server does not name. */
export function untrustedCertificate(by: 'itself' | 'unknown CA' = 'itself'): {
  key: string;
  cert: string;
} {
  const folder = mkdtempSync(join(tmpdir(), 'mediarr-cert-'));
  /* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */
  try {
    const file = (name: string) => join(folder, name);
    const [key, cert] = [file('key.pem'), file('cert.pem')];
    const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'ignore' });
    const newKey = ['-newkey', 'rsa:2048', '-nodes'];
    if (by === 'itself') {
      // prettier-ignore
      openssl('req', '-x509', ...newKey, '-days', '2', '-subj', '/CN=localhost', '-keyout', key, '-out', cert);
    } else {
      const [caKey, ca, request] = [file('ca-key.pem'), file('ca.pem'), file('request.pem')];
      // prettier-ignore
      openssl('req', '-x509', ...newKey, '-days', '2', '-subj', '/CN=Some CA', '-keyout', caKey, '-out', ca);
      openssl('req', '-new', ...newKey, '-subj', '/CN=localhost', '-keyout', key, '-out', request);
      // prettier-ignore
      openssl('x509', '-req', '-in', request, '-CA', ca, '-CAkey', caKey, '-set_serial', '1', '-days', '2', '-out', cert);
    }
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  /* eslint-enable security/detect-non-literal-fs-filename */
}
