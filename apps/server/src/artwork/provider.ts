import { setTimeout as sleep } from 'node:timers/promises';
import {
  AudiobookMetadataError,
  type AudiobookMetadataProvider,
} from '@mediarr/module-audiobooks';
import { BooksMetadataError, type BooksMetadataProvider } from '@mediarr/module-books';
import type { AudiobookMetadataRegion } from '@mediarr/shared';
import { MAX_PICTURE_BYTES, readUpTo } from './pictures.js';

/** Covers from the Cover Art Archive, Open Library and Audnexus (#644, #410). */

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
    }
  | {
      /** An audiobook's cover (#410): the address the provider answers for the ASIN. */
      from: 'audnexus';
      asin: string;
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

/**
 * Whether an earlier request was for the same title, so that a picture from it
 * still fits. More editions or another release do not make it another title.
 */
export function isSameTitle(before: CoverRequest, now: CoverRequest): boolean {
  if (before.from === 'coverartarchive' && now.from === 'coverartarchive') {
    return before.releaseGroupId !== null && now.releaseGroupId !== null
      ? before.releaseGroupId === now.releaseGroupId
      : before.releaseMbid !== null && before.releaseMbid === now.releaseMbid;
  }
  // The same ASIN is the same edition's cover (#410).
  if (before.from === 'audnexus' && now.from === 'audnexus') return before.asin === now.asin;
  if (before.from !== 'openlibrary' || now.from !== 'openlibrary') return false;
  if (before.workKey !== null && now.workKey !== null) return before.workKey === now.workKey;
  return before.editions.some(({ editionKey, isbn }) =>
    now.editions.some(
      (other) =>
        (editionKey !== null && editionKey === other.editionKey) ||
        (isbn !== null && isbn === other.isbn),
    ),
  );
}

const USER_AGENT = 'Mediarr (https://github.com/brandenk514/Mediarr)';
/** Between two requests. Open Library allows 100 covers by ISBN or edition in five minutes. */
const PACE_MS = { coverartarchive: 1000, openlibrary: 3100, audnexus: 1000 };
/** The Internet Archive holds the pictures, and is often slow. */
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;
/** Of the Cover Art Archive, best first. The last is the original, of any size. */
const FRONTS = ['front-1200', 'front-500', 'front'];
/** Enough to find a cover, for a book with dozens of editions. */
const MAX_EDITIONS = 3;

// eslint-disable-next-line security/detect-unsafe-regex -- fixed counts, nothing to go back over
const MBID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EDITION_KEY = /^OL\d+M$/;
const ISBN = /^(?:\d{9}[\dX]|\d{13})$/i;

/**
 * Both providers send on to the Internet Archive; Audnexus answers cover
 * addresses on Amazon's image CDN (#410); nothing else may be asked.
 */
function isAllowed({ protocol, hostname, port }: URL): boolean {
  return (
    protocol === 'https:' &&
    port === '' &&
    (hostname === 'coverartarchive.org' ||
      hostname === 'covers.openlibrary.org' ||
      hostname === 'archive.org' ||
      hostname.endsWith('.archive.org') ||
      hostname === 'm.media-amazon.com' ||
      hostname === 'ssl-images-amazon.com' ||
      hostname.endsWith('.ssl-images-amazon.com'))
  );
}

export function createCoverProvider({
  books,
  audiobooks,
  metadataRegion,
  fetchImpl = globalThis.fetch,
  rest = (ms, signal) => sleep(ms, undefined, { signal }),
}: {
  /** The process's one client: its limit is for the whole server. */
  books: Pick<BooksMetadataProvider, 'getWork'>;
  /** The process's one Audnexus client, for the cover address of an ASIN (#410). */
  audiobooks: Pick<AudiobookMetadataProvider, 'getBook'>;
  /** The store region the cover lookups ask in (#407's setting). */
  metadataRegion: () => Promise<AudiobookMetadataRegion>;
  fetchImpl?: typeof fetch;
  rest?: (ms: number, signal: AbortSignal) => Promise<void>;
}): CoverProvider {
  /** `moved_away`: the provider has the picture, but nothing is where it sends us. */
  async function download(
    address: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | 'moved_away' | null> {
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
          return redirects === 0 ? null : 'moved_away';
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
      async function ask(address: string) {
        await rest(PACE_MS[request.from], signal);
        return download(address, signal);
      }
      async function first(addresses: readonly string[]): Promise<Uint8Array | null> {
        for (const address of addresses) {
          const picture = await ask(address);
          if (picture !== null && picture !== 'moved_away') return picture;
        }
        return null;
      }
      if (request.from === 'audnexus') {
        // The address the provider answers for the ASIN (#410); the client
        // re-guards the ASIN and throttles its own side of the question.
        let coverImageUrl: string | null;
        try {
          coverImageUrl = (await audiobooks.getBook(request.asin, await metadataRegion()))
            .coverImageUrl;
        } catch (error) {
          if (!(error instanceof AudiobookMetadataError)) throw error;
          // The store has no such book in that region: no cover to ask for.
          if (error.reason === 'not_found') return null;
          throw new CoverProviderError(
            error.reason === 'timeout'
              ? 'timeout'
              : error.reason === 'unreachable'
                ? 'unreachable'
                : 'bad_answer',
          );
        }
        if (coverImageUrl === null) return null;
        await rest(PACE_MS.audnexus, signal);
        const picture = await download(coverImageUrl, signal);
        // A cover whose address moved away is no cover.
        return picture === 'moved_away' ? null : picture;
      }
      if (request.from === 'coverartarchive') {
        // The one that the group of all releases shows, or else that of this release.
        for (const [entity, id] of [
          ['release-group', request.releaseGroupId],
          ['release', request.releaseMbid],
        ]) {
          if (!entity || !id || !MBID.test(id)) continue;
          for (const front of FRONTS) {
            const picture = await ask(`https://coverartarchive.org/${entity}/${id}/${front}`);
            // Smaller copies can be missing where there is an original.
            if (picture === 'moved_away') continue;
            if (picture !== null) return picture;
            break;
          }
        }
        return null;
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

