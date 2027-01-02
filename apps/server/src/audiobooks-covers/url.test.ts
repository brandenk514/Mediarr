import { EventEmitter } from 'node:events';
import { lookup } from 'node:dns/promises';
import { request as sendPlain, type IncomingMessage } from 'node:http';
import { request as sendSecure } from 'node:https';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PICTURE_BYTES } from '../artwork/pictures.js';
import { fetchCoverUrl } from './url.js';

/**
 * The cover address fetch (M24, issue #410): an admin's address is untrusted
 * like any upload — never an internal one, on the first request or on a
 * redirect, and the answer stays within the picture's bounds. The requests
 * themselves are answered here; the lookup the connections ask through is
 * the file's own, over a mocked resolver, so the pinning (#826 review) — a
 * name checked once, connected to those answers only — is tested as it
 * runs. url.ts's own file documents what a real connection does with the
 * answers the lookup hands out.
 */

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('node:http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:http')>()),
  request: vi.fn(),
}));
vi.mock('node:https', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:https')>()),
  request: vi.fn(),
}));

const resolved = vi.mocked(lookup);
const PUBLIC = 'https://cdn.example.com/cover.jpg';

/** Makes every name resolve to one address, as the check of #410 sees it. */
const toAddress = (address: string) =>
  resolved.mockImplementation(async () => [{ address, family: address.includes(':') ? 6 : 4 }] as never);

type Scripted =
  | {
      status: number;
      headers?: Record<string, string>;
      body?: Uint8Array;
      endless?: boolean;
    }
  | { error: Error };

/** One connection that was made: where to, and to which checked answers. */
interface Connected {
  url: URL;
  answers: { address: string; family: number }[] | null;
}

const scripted: Scripted[] = [];
const connected: Connected[] = [];
/** Bytes an endless answer has pushed; the fetch must stop reading early. */
let endlessPushed = 0;
/** What the fake hands the lookup as its options — Node's request shape. */
let fakeLookupOptions: { hints?: number; all?: boolean } = { hints: 1024, all: true };

const CHUNK = 1024 * 1024;

/**
 * The fake `http.request`: it asks the lookup for its address the way Node
 * does — with the options Node's request asks with, an answer in the shape
 * asked, and an error ending the request — and answers with the scripted
 * result only once the request is ended, the way Node does: http.request,
 * unlike http.get, sends nothing until end(). A request whose lookup fails
 * never connects, which is what the block tests below see.
 */
function fakeRequest(
  url: URL,
  options: Record<string, unknown>,
  callback: (answer: IncomingMessage) => void,
): EventEmitter {
  const pending = new EventEmitter();
  const signal = options.signal as AbortSignal | undefined;
  const entry: Connected = { url: new URL(String(url)), answers: null };
  const aborted = () =>
    Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
  const later = (task: () => void) =>
    queueMicrotask(() => {
      if (signal?.aborted) pending.emit('error', aborted());
      else task();
    });

  // Node sends a request only once it is ended, and http.request does not
  // end it by itself; the fake answers the same way — once the lookup has
  // answered and the request has been ended — so a fetch that forgets to
  // end its request gets no answer here either.
  let ended = false;
  let looked = false;
  let answered = false;
  const finish = (): void => {
    if (ended && looked && !answered) {
      answered = true;
      answer();
    }
  };
  (pending as EventEmitter & { end: () => EventEmitter }).end = () => {
    ended = true;
    finish();
    return pending;
  };

  function answer(): void {
    const next = scripted.shift() ?? { status: 200, body: new Uint8Array() };
    if ('error' in next) {
      later(() => pending.emit('error', next.error));
      return;
    }
    const body =
      next.endless === true
        ? Readable.from(
            (function* endless() {
              while (true) {
                endlessPushed += CHUNK;
                yield new Uint8Array(CHUNK);
              }
            })(),
          )
        : Readable.from([next.body ?? new Uint8Array()]);
    const stream = Object.assign(body, {
      statusCode: next.status,
      headers: next.headers ?? {},
    });
    later(() => callback(stream as unknown as IncomingMessage));
  }

  const pinned = options.lookup as
    | ((
        hostname: string,
        options: unknown,
        callback: (
          error: Error | null,
          answers?: string | { address: string; family: number }[],
          family?: number,
        ) => void,
      ) => void)
    | undefined;
  if (signal?.aborted === true) {
    later(() => pending.emit('error', aborted()));
    return pending;
  }
  if (typeof pinned === 'function') {
    pinned(entry.url.hostname, fakeLookupOptions, (error, answers, family) => {
      if (error !== null) {
        later(() => pending.emit('error', error));
        return;
      }
      // Node takes the whole array only when it asked for every answer, and
      // a single address when it did not — the other shape is not an address
      // it can use, as ERR_INVALID_IP_ADDRESS (#826 review's pin rides
      // either shape).
      const wantsAll = fakeLookupOptions.all === true;
      const isList = Array.isArray(answers);
      if (wantsAll !== isList) {
        later(() =>
          pending.emit(
            'error',
            Object.assign(new Error('Invalid IP address'), { code: 'ERR_INVALID_IP_ADDRESS' }),
          ),
        );
        return;
      }
      entry.answers = isList
        ? (answers as { address: string; family: number }[])
        : [{ address: answers as string, family: family ?? 0 }];
      connected.push(entry);
      looked = true;
      finish();
    });
    return pending;
  }
  connected.push(entry);
  looked = true;
  finish();
  return pending;
}

beforeEach(() => {
  resolved.mockReset();
  toAddress('93.184.216.34');
  scripted.length = 0;
  connected.length = 0;
  endlessPushed = 0;
  fakeLookupOptions = { hints: 1024, all: true };
  // The fake stands in for the real request — the cast is the repo's way of
  // putting a fake with a hand-read `options` in a mock's place.
  vi.mocked(sendPlain).mockReset().mockImplementation(fakeRequest as unknown as typeof sendPlain);
  vi.mocked(sendSecure).mockReset().mockImplementation(fakeRequest as unknown as typeof sendSecure);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const image = (text = 'picture-bytes') => new Uint8Array(Buffer.from(text));
const to = (location: string) => ({ status: 302, headers: { location } });

describe('the cover address fetch (#410)', () => {
  it('takes the bytes at a public address, within its bounds', async () => {
    scripted.push({ status: 200, body: image() });
    expect(Buffer.from(await fetchCoverUrl(PUBLIC)).toString()).toBe('picture-bytes');
    expect(connected).toHaveLength(1);
    expect(String(connected[0]!.url)).toBe(PUBLIC);
    const options = vi.mocked(sendSecure).mock.calls[0]![1] as Record<string, unknown>;
    expect(options.headers).toMatchObject({ accept: 'image/*' });
    expect(String((options.headers as Record<string, string>)['user-agent'])).toContain('Mediarr');
  });

  it.each([
    'file:///etc/passwd',
    'ftp://cdn.example.com/cover.jpg',
    'https://user:pass@cdn.example.com/cover.jpg',
    'not a url',
  ])('blocks %s before it is resolved', async (address) => {
    await expect(fetchCoverUrl(address)).rejects.toMatchObject({ reason: 'blocked' });
    expect(resolved).not.toHaveBeenCalled();
    expect(connected).toHaveLength(0);
  });

  it.each([
    '0.0.0.8',
    '10.1.2.3',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '169.254.10.10',
    '172.16.0.9',
    '172.31.255.9',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.0.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
  ])('blocks the internal v4 address %s', async (address) => {
    toAddress(address);
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(connected).toHaveLength(0);
  });

  it.each([
    '::',
    '::1',
    // The two forms the #826 review found reaching a connection attempt.
    '::7f00:1',
    'fec0::1',
    '::ffff:10.0.0.1',
    '::ffff:127.0.0.1',
    '64:ff9b::a9fe:a9fe',
    '100::1',
    '2001:db8::1',
    '2002:7f00:0001::',
    '2002:c0a8:0101::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
  ])('blocks the internal v6 address %s', async (address) => {
    toAddress(address);
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(connected).toHaveLength(0);
  });

  it.each(['100.63.0.1', '172.15.0.1', '172.32.0.1', '93.184.216.34'])(
    'does not block the public v4 address %s',
    async (address) => {
      toAddress(address);
      scripted.push({ status: 200, body: image() });
      expect(await fetchCoverUrl(PUBLIC)).not.toBeNull();
      expect(connected).toHaveLength(1);
    },
  );

  it('does not block a public v6 address', async () => {
    toAddress('2001:4860:4860::8888');
    scripted.push({ status: 200, body: image() });
    expect(await fetchCoverUrl(PUBLIC)).not.toBeNull();
  });

  it('does not block a v4 address the v6 forms carry inside them', async () => {
    // The mapped, 64:ff9b and 6to4 forms are judged by their v4 (#826 review).
    for (const address of ['::ffff:93.184.216.34', '64:ff9b::93.184.216.34', '2002:5db8:d822::']) {
      toAddress(address);
      scripted.length = 0;
      connected.length = 0;
      scripted.push({ status: 200, body: image() });
      expect(await fetchCoverUrl(PUBLIC), address).not.toBeNull();
    }
    // And the internal ones inside them are not.
    for (const address of ['::ffff:10.0.0.1', '64:ff9b::10.0.0.1', '2002:0a00:0001::']) {
      toAddress(address);
      await expect(fetchCoverUrl(PUBLIC), address).rejects.toMatchObject({ reason: 'blocked' });
    }
  });

  it('blocks a name that resolves to more than one address when one is internal', async () => {
    resolved.mockImplementation(
      async () =>
        [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.1', family: 4 },
        ] as never,
    );
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(connected).toHaveLength(0);
  });

  it('blocks a literal internal address, brackets included for v6', async () => {
    await expect(fetchCoverUrl('http://127.0.0.1/cover.jpg')).rejects.toMatchObject({
      reason: 'blocked',
    });
    await expect(fetchCoverUrl('http://[::1]/cover.jpg')).rejects.toMatchObject({
      reason: 'blocked',
    });
    expect(resolved).not.toHaveBeenCalled();
    expect(connected).toHaveLength(0);
  });

  it('answers unreachable when the name resolves to nothing', async () => {
    resolved.mockRejectedValue(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'unreachable' });
    resolved.mockReset();
    resolved.mockResolvedValue([] as never);
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'unreachable' });
    expect(connected).toHaveLength(0);
  });

  it('answers unreachable when the fetch itself fails', async () => {
    scripted.push({ error: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'unreachable' });
  });

  it('pins the connection to the checked address when a second lookup would answer differently', async () => {
    // A rebinding name (#826 review): public for the check, internal for a
    // second resolution. The fetch asked the resolver once, and both the
    // first request and the redirect of the same name went to the checked
    // address — the second answer never reached a connection.
    resolved
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
      .mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as never);
    scripted.push(to('https://cdn.example.com/moved.jpg'), { status: 200, body: image() });
    expect(Buffer.from((await fetchCoverUrl('https://cdn.example.com/cover.jpg'))!).toString()).toBe(
      'picture-bytes',
    );
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(connected).toHaveLength(2);
    for (const { answers } of connected) {
      expect(answers).toEqual([{ address: '93.184.216.34', family: 4 }]);
    }
  });

  it('answers the single checked address when Node does not ask for all', async () => {
    // Node without Happy Eyeballs asks the lookup for the one address it
    // will connect to (#826 review): the pin answers in that shape — an
    // array there would answer ERR_INVALID_IP_ADDRESS, as Node does.
    fakeLookupOptions = { hints: 1024 };
    toAddress('93.184.216.34');
    scripted.push({ status: 200, body: image() });
    expect(await fetchCoverUrl(PUBLIC)).not.toBeNull();
    expect(connected).toHaveLength(1);
    expect(connected[0]!.answers).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('follows a redirect, and checks the address it leads to', async () => {
    scripted.push(to('https://other.example.com/moved.jpg'), { status: 200, body: image() });
    expect(Buffer.from((await fetchCoverUrl(PUBLIC))!).toString()).toBe('picture-bytes');
    expect(connected).toHaveLength(2);
    expect(String(connected[1]!.url)).toBe('https://other.example.com/moved.jpg');
    expect(resolved).toHaveBeenCalledWith('other.example.com', { all: true, verbatim: true });
  });

  it('resolves a relative redirect against the address it came from', async () => {
    scripted.push(to('/moved.jpg'), { status: 200, body: image() });
    expect(await fetchCoverUrl(PUBLIC)).not.toBeNull();
    expect(String(connected[1]!.url)).toBe('https://cdn.example.com/moved.jpg');
    // The same name: the checked answers are reused, the resolver not asked again.
    expect(resolved).toHaveBeenCalledTimes(1);
  });

  it('blocks a redirect to an internal address, after one fetch', async () => {
    // The first hop public, the redirect's own address internal.
    scripted.push(to('http://127.0.0.1/cover.jpg'));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(connected).toHaveLength(1);
  });

  it('blocks a redirect whose name resolves internal, after one fetch', async () => {
    resolved.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never);
    toAddress('10.0.0.1');
    scripted.push(to('https://other.example.com/moved.jpg'));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'blocked' });
    expect(connected).toHaveLength(1);
  });

  it('gives up on a chain that keeps redirecting', async () => {
    scripted.push(...Array.from({ length: 6 }, () => to('https://cdn.example.com/next.jpg')));
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'too_many_redirects' });
    expect(connected).toHaveLength(6);
  });

  it('answers bad_answer to an error, and to a redirect with nowhere to go', async () => {
    scripted.push({ status: 503, body: image('busy') });
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'bad_answer' });
    scripted.length = 0;
    scripted.push({ status: 302 });
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'bad_answer' });
  });

  it('stops reading an answer that is too large', async () => {
    scripted.push({ status: 200, endless: true });
    await expect(fetchCoverUrl(PUBLIC)).rejects.toMatchObject({ reason: 'too_large' });
    expect(endlessPushed).toBeLessThan(MAX_PICTURE_BYTES + 3 * CHUNK);
  });

  it('lets an abort during the lookup end the fetch with the caller\'s own abort', async () => {
    const controller = new AbortController();
    // The resolver never answers; the abort races it and ends the fetch.
    resolved.mockImplementation(() => new Promise<never>(() => undefined));
    const fetching = fetchCoverUrl(PUBLIC, controller.signal);
    await vi.waitFor(() => expect(resolved).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(fetching).rejects.toMatchObject({ name: 'AbortError' });
    expect(connected).toHaveLength(0);
  });

  it("hands the caller's own abort back, rather than a cover failure", async () => {
    const controller = new AbortController();
    controller.abort();
    scripted.push({ status: 200, body: image() });
    await expect(fetchCoverUrl(PUBLIC, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(connected).toHaveLength(0);
  });
});