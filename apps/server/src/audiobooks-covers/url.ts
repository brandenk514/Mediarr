import { lookup } from 'node:dns/promises';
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
 * The residual DNS-rebinding gap stays: the check and the fetch resolve a
 * hostname twice, and a name whose answers differ between them could pass
 * the check on an address the fetch does not use. Every hop is checked the
 * same way, which is the bound the issue names; pinning the connection to
 * the checked address would take a dispatcher the fetch does not expose.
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
      // A trailing IPv4 ("::ffff:127.0.0.1") fills the last two groups.
      const lastColon = tail.lastIndexOf(':');
      const v4 = ipv4(tail.slice(lastColon + 1));
      if (v4 === null) return null;
      const beforeGroups = parseGroups(tail.slice(0, lastColon));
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
 * The v6 ranges an internal or reserved address falls in (#410): the
 * unspecified and loopback addresses, the IPv4-mapped and IPv4-embedded
 * forms (checked as v4), discard-only, documentation, 6to4, and the
 * unique-local, link-local and multicast prefixes.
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
  if (bytes[0] === 0x01 && bytes[1] === 0x00) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return isPrivateV4(bytes.slice(2, 6));
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true;
  return bytes[0] === 0xff;
}

/** Throws `blocked` unless the URL is a public http(s) address, and `unreachable` when its name has none. */
async function assertFetchable(address: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new CoverUrlError('blocked');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CoverUrlError('blocked');
  if (url.username !== '' || url.password !== '') throw new CoverUrlError('blocked');
  // A literal IPv6 host carries its brackets here; the resolver wants them gone.
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new CoverUrlError('unreachable');
  }
  if (addresses.length === 0) throw new CoverUrlError('unreachable');
  for (const { address: ip } of addresses) {
    const v4 = ipv4(ip);
    const v6 = v4 === null ? ipv6(ip) : null;
    const privateAddress = v4 !== null ? isPrivateV4(v4) : v6 === null || isPrivateV6(v6);
    if (privateAddress) throw new CoverUrlError('blocked');
  }
  return url;
}

/* ---------------------------------------------------------------- the fetch */

/**
 * The bytes at an admin's cover address (#410): every redirect is checked
 * like the first address, and the answer is read up to the picture's size
 * bound within the time bound. Throws CoverUrlError.
 */
export async function fetchCoverUrl(address: string, signal?: AbortSignal): Promise<Uint8Array> {
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal === undefined ? limit : AbortSignal.any([signal, limit]);
  try {
    let url = await assertFetchable(address);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const response = await fetch(url, {
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT, accept: 'image/*' },
        signal: combined,
      });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location !== null) {
        await response.body?.cancel();
        url = await assertFetchable(new URL(location, url).href);
        continue;
      }
      if (!response.ok || response.body === null) {
        await response.body?.cancel();
        throw new CoverUrlError('bad_answer');
      }
      const bytes = await readUpTo(response.body, MAX_PICTURE_BYTES);
      if (bytes === null) throw new CoverUrlError('too_large');
      return bytes;
    }
    throw new CoverUrlError('too_many_redirects');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof CoverUrlError) throw error;
    throw new CoverUrlError(limit.aborted ? 'timeout' : 'unreachable');
  }
}