import { setTimeout as sleep } from 'node:timers/promises';
import { BooksMetadataError, type BooksMetadataProvider } from '@mediarr/module-books';
import { MAX_PICTURE_BYTES } from './pictures.js';

/** Covers from the Cover Art Archive and Open Library (issue #644). */

export type CoverRequest =
  | {
      from: 'coverartarchive';
      releaseGroupId: string | null;
      releaseMbid: string | null;
    }
  | {
      from: 'openlibrary';
      workKey: string | null;
      editions: readonly { editionKey: string | null; isbn: string | null }[];
    };

/** The provider did not answer, or not with a clear yes or no. To be asked again. */
export class CoverProviderError extends Error {
  constructor(readonly code: 'unreachable' | 'timeout' | 'bad_answer' | 'too_many_redirects') {
    super(code);
    this.name = 'CoverProviderError';
  }
}

export interface CoverProvider {
  /** Null when the provider has no cover. Takes its time: only for background work. */
  cover(request: CoverRequest, signal: AbortSignal): Promise<Uint8Array | null>;
}

const USER_AGENT = 'Mediarr (https://github.com/brandenk514/Mediarr)';
/** Between two requests. Open Library allows 100 covers by ISBN or edition in five minutes. */
const PACE_MS = { coverartarchive: 1000, openlibrary: 3100 };
/** The Internet Archive holds the pictures, and is often slow. */
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;
/** Enough to find a cover, for a book with dozens of editions. */
const MAX_EDITIONS = 3;

// eslint-disable-next-line security/detect-unsafe-regex -- fixed counts, nothing to go back over
const MBID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EDITION_KEY = /^OL\d+M$/;
const ISBN = /^(?:\d{9}[\dX]|\d{13})$/i;

/** Both providers send on to the Internet Archive; nothing else may be asked. */
function isAllowed({ protocol, hostname, port }: URL): boolean {
  return (
    protocol === 'https:' &&
    port === '' &&
    (hostname === 'coverartarchive.org' ||
      hostname === 'covers.openlibrary.org' ||
      hostname === 'archive.org' ||
      hostname.endsWith('.archive.org'))
  );
}

export function createCoverProvider({
  books,
  fetchImpl = globalThis.fetch,
  rest = (ms, signal) => sleep(ms, undefined, { signal }),
}: {
  /** The process's one client: its limit is for the whole server. */
  books: Pick<BooksMetadataProvider, 'getWork'>;
  fetchImpl?: typeof fetch;
  rest?: (ms: number, signal: AbortSignal) => Promise<void>;
}): CoverProvider {
  async function download(address: string, signal: AbortSignal): Promise<Uint8Array | null> {
    const limit = AbortSignal.timeout(TIMEOUT_MS);
    try {
      let url = new URL(address);
      for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
        if (!isAllowed(url)) throw new CoverProviderError('bad_answer');
        const response = await fetchImpl(url, {
          redirect: 'manual',
          headers: { 'user-agent': USER_AGENT, accept: 'image/*' },
          signal: AbortSignal.any([signal, limit]),
        });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location !== null) {
          await response.body?.cancel();
          url = new URL(location, url);
          if (url.protocol === 'http:') url.protocol = 'https:';
          continue;
        }
        if (response.status === 404) {
          await response.body?.cancel();
          return null;
        }
        if (!response.ok || response.body === null) {
          await response.body?.cancel();
          throw new CoverProviderError('bad_answer');
        }
        return await readUpTo(response.body, MAX_PICTURE_BYTES);
      }
      throw new CoverProviderError('too_many_redirects');
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CoverProviderError) throw error;
      throw new CoverProviderError(limit.aborted ? 'timeout' : 'unreachable');
    }
  }

  async function workCover(workKey: string): Promise<string | null> {
    try {
      return (await books.getWork(workKey))?.coverImageUrl ?? null;
    } catch (error) {
      if (error instanceof BooksMetadataError && error.reason === 'not_found') return null;
      throw new CoverProviderError('unreachable');
    }
  }

  return {
    async cover(request, signal) {
      async function first(addresses: readonly string[]): Promise<Uint8Array | null> {
        for (const address of addresses) {
          await rest(PACE_MS[request.from], signal);
          const picture = await download(address, signal);
          if (picture !== null) return picture;
        }
        return null;
      }
      if (request.from === 'coverartarchive') {
        // The one that the group of all releases shows, or else that of this release.
        return first(
          Object.entries({
            'release-group': request.releaseGroupId,
            release: request.releaseMbid,
          }).flatMap(([entity, id]) =>
            id !== null && MBID.test(id)
              ? [`https://coverartarchive.org/${entity}/${id}/front-1200`]
              : [],
          ),
        );
      }
      const editions = request.editions.flatMap(({ editionKey, isbn }) => {
        if (editionKey !== null && EDITION_KEY.test(editionKey)) return [`olid/${editionKey}`];
        return isbn !== null && ISBN.test(isbn) ? [`isbn/${isbn}`] : [];
      });
      const picture = await first(
        editions
          .slice(0, MAX_EDITIONS)
          // Without `default=false`, a book without a cover gets an empty picture.
          .map((id) => `https://covers.openlibrary.org/b/${id}-L.jpg?default=false`),
      );
      if (picture !== null || request.workKey === null) return picture;
      const address = await workCover(request.workKey);
      return address === null ? null : first([`${address}?default=false`]);
    },
  };
}

/** Null for a picture that is too large to use. */
async function readUpTo(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop cancels the download.
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
