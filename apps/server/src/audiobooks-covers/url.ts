import { lookup } from 'node:dns/promises';
import { request as sendPlain, type IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { request as sendSecure } from 'node:https';
import { MAX_PICTURE_BYTES, readUpTo } from '../artwork/pictures.js';

/**
 * Fetches a cover an admin set by address (M24, issue #410). The address
 * is untrusted like any upload: it must be http(s) with no credentials in
 * it, it must never resolve to an internal address — on the first request
 * or on any redirect — and what it answers is read up to the picture's
 * size bound, within a time bound of its own. Failures surface as
 * CoverUrlError with a static reason; addresses and bodies never reach a
 * message.
 *
 * The connection is pinned to the addresses the check resolved (#826
 * review): every request of this fetch — the first and every redirect —
 * asks `node:http` for its address through a lookup that resolves a name
 * once, checks every answer there, and hands out those addresses only. The
 * check and the connection cannot disagree, so a name whose answers differ
 * between them cannot pass the check on an address the fetch does not use.
 * The hostname stays in the URL, so the `Host` header and the certificate
 * check keep working. An address written as a literal connects without a
 * lookup, so it is checked before the request instead.
 */

export type CoverUrlErrorReason =
  | 'blocked'
  | 'too_large'
  | 'timeout'
  | 'unreachable'
  | 'bad_answer'
  | 'too_many_redirects';

export class CoverUrlError extends Error {
  constructor(readonly reason: CoverUrlErrorReason) {
    super(`cover address failure: ${reason}`);
    this.name = 'CoverUrlError';
  }
}

const USER_AGENT = 'Mediarr (https://github.com/brandenk514/Mediarr)';
const MAX_REDIRECTS = 5;
/** One cover from one address: long enough for a slow CDN, short enough to answer. */
const TIMEOUT_MS = 30_000;

/** An address the check found internal: the request may not connect to it. */
class BlockedAddress extends Error {
  constructor() {
    super('cover address failure: internal address');
    this.name = 'BlockedAddress';
  }
}

/* ---------------------------------------------------------------- address checks */

function ipv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

/**
 * The v4 ranges an internal or reserved address falls in (#410): the
 * private and loopback blocks, CGNAT, link-local, the benchmark and
 * documentation blocks, and everything at 224.0.0.0/4 and above.
 */
function isPrivateV4(bytes: readonly number[]): boolean {
  const [a, b = 0, c = 0] = bytes;
  if (a === undefined) return true;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** Expands an IPv6 address to its sixteen bytes; null for anything else. */
function ipv6(address: string): number[] | null {
  if (!address.includes(':')) return null;
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const [head, tail] = halves;
  const parseGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const groups: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };
  const headGroups = parseGroups(head ?? '');
  if (headGroups === null) return null;
  let tailGroups: number[] | null = null;
  if (tail !== undefined) {
    if (tail.includes('.')) {
      // A trailing IPv4 ("::ffff:127.0.0.1", "64:ff9b::93.184.216.34") fills
      // the last two groups; the part before it may be empty.
      const lastColon = tail.lastIndexOf(':');
      const v4 = ipv4(lastColon === -1 ? tail : tail.slice(lastColon + 1));
      if (v4 === null) return null;
      const beforeGroups = parseGroups(lastColon === -1 ? '' : tail.slice(0, lastColon));
      if (beforeGroups === null) return null;
      tailGroups = [...beforeGroups, ((v4[0]! << 8) | v4[1]!) & 0xffff, ((v4[2]! << 8) | v4[3]!) & 0xffff];
    } else {
      tailGroups = parseGroups(tail);
      if (tailGroups === null) return null;
    }
  }
  if (tailGroups === null) return headGroups.length === 8 ? toBytes(headGroups) : null;
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 0) return null;
  return toBytes([...headGroups, ...Array(missing).fill(0), ...tailGroups]);
}

/** The sixteen bytes of eight 16-bit groups; what the checks below walk over. */
function toBytes(groups: readonly number[]): number[] {
  return groups.flatMap((group) => [(group >> 8) & 0xff, group & 0xff]);
}

/**
 * The v6 rule (#410, #826 review): an address is public only inside the
 * global unicast block `2000::/3`, minus the documentation block below —
 * everything else, `::7f00:1` and `fec0::1` among them, is internal. The
 * forms that carry a v4 address inside them — the IPv4-mapped one,
 * `64:ff9b::/96` and 6to4's `2002::/16` — are judged by that address, so a
 * mapped public v4 stays reachable and a mapped internal one does not.
 */
function isPrivateV6(bytes: readonly number[]): boolean {
  if (bytes.every((byte) => byte === 0)) return true;
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return true;
  const isV4Mapped =
    bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (isV4Mapped) return isPrivateV4(bytes.slice(12));
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    return isPrivateV4(bytes.slice(12));
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return isPrivateV4(bytes.slice(2, 6));
  // Outside 2000::/3 nothing is a public address.
  const [first = 0] = bytes;
  if (first < 0x20 || first > 0x3f) return true;
  // 2001:db8::/32, the documentation block.
  return bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8;
}

/** Whether an answer of the resolver may be connected to (#410). */
function isPublic(address: string): boolean {
  const v4 = ipv4(address);
  const v6 = v4 === null ? ipv6(address) : null;
  return v4 !== null ? !isPrivateV4(v4) : v6 !== null && !isPrivateV6(v6);
}

/** Throws `blocked` unless the address is a public http(s) URL without credentials. */
function parseAddress(address: string): URL {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new CoverUrlError('blocked');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CoverUrlError('blocked');
  if (url.username !== '' || url.password !== '') throw new CoverUrlError('blocked');
  return url;
}

/* ---------------------------------------------------------------- the pinned fetch */

/** One resolved answer, as the lookup hands it to the connection. */
interface CheckedAnswer {
  address: string;
  family: number;
}

/**
 * The lookup that pins a fetch to checked addresses (#826 review): a name
 * is resolved once, every answer is checked there, and the addresses the
 * connection receives are those only — for this request and for every
 * redirect of the same fetch. A second lookup of the name, from a rebinding
 * resolver or from another hop, returns the checked answers again and never
 * consults the resolver; an answer that is internal never reaches a
 * connection. The abort races the resolution, so the time bound covers the
 * lookup as well.
 */
function pinLookup(
  checked: Map<string, CheckedAnswer[]>,
  signal: AbortSignal,
): (
  hostname: string,
  options: unknown,
  // The callback a `LookupFunction` takes (#826 review): the address union
  // and the optional family are Node's shape, and Node asks for the address
  // even with an error — the error calls pass an empty string, and Node
  // reads the error. The lookup answers with checked addresses only, in the
  // shape Node's own `all` option asks for: the whole array when it asks
  // for every answer, and the single address it will connect to otherwise —
  // an array where Node expects one address answers ERR_INVALID_IP_ADDRESS.
  callback: (error: Error | null, address: string | CheckedAnswer[], family?: number) => void,
) => void {
  return (hostname, options, callback) => {
    const wantsAll = (options as { all?: boolean } | undefined)?.all === true;
    const handOut = (addresses: CheckedAnswer[]): void => {
      if (wantsAll) callback(null, addresses);
      else callback(null, addresses[0]!.address, addresses[0]!.family);
    };
    const known = checked.get(hostname);
    if (known !== undefined) {
      handOut(known);
      return;
    }
    let settled = false;
    const stop = () => {
      settled = true;
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      stop();
      callback(signal.reason instanceof Error ? signal.reason : new Error('aborted'), '');
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    lookup(hostname, { all: true, verbatim: true }).then(
      (answers) => {
        if (settled) return;
        stop();
        if (answers.length === 0) {
          // A name that resolves to nothing: not reachable, not blocked.
          callback(new Error('the name resolved to no address'), '');
          return;
        }
        if (answers.some(({ address }) => !isPublic(address))) {
          callback(new BlockedAddress(), '');
          return;
        }
        const addresses = answers.map(({ address, family }) => ({ address, family }));
        checked.set(hostname, addresses);
        handOut(addresses);
      },
      (error: unknown) => {
        if (settled) return;
        stop();
        callback(error instanceof Error ? error : new Error('lookup failed'), '');
      },
    );
  };
}

/** One request, through the pinned lookup; the answer as it comes. */
function send(
  url: URL,
  options: { signal: AbortSignal; lookup: ReturnType<typeof pinLookup> },
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'https:' ? sendSecure : sendPlain;
    const pending = request(
      url,
      {
        headers: { 'user-agent': USER_AGENT, accept: 'image/*' },
        signal: options.signal,
        lookup: options.lookup,
      },
      resolve,
    );
    pending.on('error', reject);
    // http.request, unlike http.get, sends nothing until the request is
    // ended; without this the fetch would connect and then wait out the
    // whole time bound for an answer no request ever asked for.
    pending.end();
  });
}

/** The first of the answer's `location` values; a repeated one is malformed anyway. */
function locationOf(answer: IncomingMessage): string | null {
  const value = answer.headers['location'];
  if (value === undefined) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

/* ---------------------------------------------------------------- the fetch */

/**
 * The bytes at an admin's cover address (#410): every redirect is checked
 * like the first address — and connects to checked addresses only — and
 * the answer is read up to the picture's size bound within the time bound.
 * Throws CoverUrlError.
 */
export async function fetchCoverUrl(address: string, signal?: AbortSignal): Promise<Uint8Array> {
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal === undefined ? limit : AbortSignal.any([signal, limit]);
  const checked = new Map<string, CheckedAnswer[]>();
  const lookup = pinLookup(checked, combined);
  try {
    let url = parseAddress(address);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      // A literal address connects without a lookup, so it is checked here (#410).
      const literal = url.hostname.replace(/^\[(.*)\]$/, '$1');
      if (isIP(literal) !== 0 && !isPublic(literal)) throw new BlockedAddress();
      const answer = await send(url, { signal: combined, lookup });
      const status = answer.statusCode ?? 0;
      const location = locationOf(answer);
      if (status >= 300 && status < 400 && location !== null) {
        answer.destroy();
        url = parseAddress(new URL(location, url).href);
        continue;
      }
      if (status < 200 || status >= 300) {
        answer.destroy();
        throw new CoverUrlError('bad_answer');
      }
      const bytes = await readUpTo(answer, MAX_PICTURE_BYTES);
      if (bytes === null) throw new CoverUrlError('too_large');
      return bytes;
    }
    throw new CoverUrlError('too_many_redirects');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof CoverUrlError) throw error;
    if (error instanceof BlockedAddress) throw new CoverUrlError('blocked');
    throw new CoverUrlError(limit.aborted ? 'timeout' : 'unreachable');
  }
}