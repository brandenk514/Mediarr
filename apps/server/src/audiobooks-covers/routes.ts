import { type Response, raw, Router } from 'express';
import { z } from 'zod';
import {
  AudiobookMetadataError,
  type AudiobookMetadataErrorReason,
  type AudiobookMetadataProvider,
} from '@mediarr/module-audiobooks';
import {
  artworkUrl,
  AUDIOBOOK_AUTHOR_COVER_PICK_REQUEST,
  AUDIOBOOK_COVER_PICK_REQUEST,
  AUDIOBOOK_COVER_STATE_DTO,
  AUDIOBOOK_COVER_URL_REQUEST,
  ERROR_RESPONSE,
  type AudiobookCoverState,
} from '@mediarr/shared';
import type { AudiobookSettingsStore } from '../audiobooks-scan/settings.js';
import { type ArtworkCache } from '../artwork/cache.js';
import { fromPictureFile, MAX_PICTURE_BYTES, versionOf } from '../artwork/pictures.js';
import { ManagementError } from '../management/service.js';
import type { AudiobookCoverKind, AudiobookCoverStore } from './store.js';
import { CoverUrlError, fetchCoverUrl, type CoverUrlErrorReason } from './url.js';

// Ids are uuids; validating before the store keeps a malformed param from
// reaching Postgres as an invalid-uuid query error, the way the management
// routes do (#123).
const ID_SCHEMA = z.string().uuid();

/**
 * The audiobook cover routes (M24, issue #410): the hand on a book's cover
 * and an author's image — pick it from the provider's results, upload one,
 * set one by an address on the open web, or remove it — admins only, under
 * /api/v1/audiobooks beside the editing routes (#408). Every cover a hand
 * sets is stored with the `manual` source the artwork job never replaces:
 * a rescan or a match (#409) leaves it alone. The pictures themselves are
 * served by the artwork route (#644) to signed-in users.
 */
export interface AudiobookCoverRouteDeps {
  store: AudiobookCoverStore;
  cache: Pick<ArtworkCache, 'write' | 'asFile' | 'remove'>;
  provider: Pick<AudiobookMetadataProvider, 'getBook' | 'getAuthor'>;
  settings: Pick<AudiobookSettingsStore, 'get'>;
  /**
   * Starts the artwork job (#644): after a removal, the automatic cover
   * comes back at once instead of waiting for the job's own schedule — six
   * hours at most (#826 review). The worker swallows a start that failed,
   * the way the artwork route's onLost does (#644).
   */
  startArtwork: () => Promise<void>;
  now?: () => Date;
}

/** The metadata provider's failures, answered the way #407's routes answer them. */
const STATUS_BY_REASON: Record<AudiobookMetadataErrorReason, number> = {
  not_found: 404,
  rate_limited: 429,
  upstream: 502,
  timeout: 502,
  unreachable: 502,
  invalid_response: 502,
};

/** A cover address's failures: static codes only, never the address itself. */
const URL_STATUS: Record<CoverUrlErrorReason, [number, string]> = {
  blocked: [400, 'url_blocked'],
  too_large: [413, 'image_too_large'],
  timeout: [502, 'timeout'],
  unreachable: [502, 'unreachable'],
  bad_answer: [502, 'bad_answer'],
  too_many_redirects: [502, 'too_many_redirects'],
};

export function audiobookCoverRoutes(deps: AudiobookCoverRouteDeps): Router {
  const router = Router();
  const { store, cache, provider, settings, startArtwork } = deps;
  const now = deps.now ?? (() => new Date());

  // An upload rides as the raw body: the global express.json limit is 1 MB
  // (#410 acceptance), and a cover may be larger. The parser takes any
  // content type, so the content check — not the header — decides what is
  // an image; JSON bodies the global parser already took arrive as objects
  // and fail that check like any other body that is not a picture.
  const uploadBody = raw({ type: () => true, limit: MAX_PICTURE_BYTES });

  async function answer(res: Response, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (error instanceof ManagementError) {
        res.status(error.status).json(ERROR_RESPONSE.parse({ error: error.code }));
        return;
      }
      if (error instanceof AudiobookMetadataError) {
        res.status(STATUS_BY_REASON[error.reason]).json(ERROR_RESPONSE.parse({ error: error.reason }));
        return;
      }
      if (error instanceof CoverUrlError) {
        const [status, code] = URL_STATUS[error.reason];
        res.status(status).json(ERROR_RESPONSE.parse({ error: code }));
        return;
      }
      throw error;
    }
  }

  /** Turns bytes into the picture's files and writes them; answers with the version they hash to. */
  async function storePicture(
    kind: AudiobookCoverKind,
    titleId: string,
    bytes: Uint8Array,
  ): Promise<string> {
    // ffmpeg draws the picture anew as a JPEG, so nothing of an uploaded or
    // fetched file ever reaches a browser — the artwork job's posture (#644).
    const pictures = await cache.asFile(bytes, (open) =>
      fromPictureFile(open, 'cover', new AbortController().signal),
    );
    // SVG and everything that is not a picture answer as null here.
    if (pictures === null) throw new ManagementError(415, 'not_an_image');
    const version = versionOf(pictures);
    await cache.write({ kind, titleId, type: 'cover', version }, pictures);
    return version;
  }

  /** Writes the row of a cover a hand set, and answers its state. */
  async function setManualCover(
    kind: AudiobookCoverKind,
    titleId: string,
    sourceKey: string,
    version: string,
    providerKey: string | null,
  ): Promise<AudiobookCoverState> {
    await store.saveCover(kind, titleId, {
      source: 'manual',
      sourceKey,
      version,
      providerKey,
      providerCheckedAt: providerKey === null ? null : now(),
      checkedAt: now(),
    });
    return AUDIOBOOK_COVER_STATE_DTO.parse({
      source: 'manual',
      version,
      url: artworkUrl(kind, titleId, 'cover', version),
    });
  }

  // ------------------------------------------------------------- book covers

  // Pick a book's cover from the provider's results (#410). The ASIN names
  // the picked result; without one the book falls back to the ASIN it
  // already carries, and a book with neither has nothing to ask for.
  router.put('/covers/:bookId', (req, res, next) => {
    answer(res, async () => {
      const id = ID_SCHEMA.safeParse(req.params.bookId);
      const body = AUDIOBOOK_COVER_PICK_REQUEST.safeParse(req.body ?? {});
      if (!id.success || !body.success) throw new ManagementError(400, 'invalid_request');
      const book = await store.book(id.data);
      if (book === null) throw new ManagementError(404, 'book_not_found');
      const asin = body.data.asin ?? book.asin;
      if (asin === null) throw new ManagementError(409, 'no_asin');
      const region = body.data.region ?? (await settings.get()).metadataRegion;
      const address = (await provider.getBook(asin, region)).coverImageUrl;
      if (address === null) throw new ManagementError(404, 'no_cover');
      const version = await storePicture('audiobook', id.data, await fetchCoverUrl(address));
      res.json(await setManualCover('audiobook', id.data, 'provider', version, JSON.stringify({ from: 'audnexus', asin })));
    }).catch(next);
  });

  // Set a book's cover by an address on the open web (#410): the address is
  // checked like any cover address — never an internal one, on the first
  // request or on a redirect — and the answer is read within the size and
  // time bounds.
  router.put('/covers/:bookId/url', (req, res, next) => {
    answer(res, async () => {
      const id = ID_SCHEMA.safeParse(req.params.bookId);
      const body = AUDIOBOOK_COVER_URL_REQUEST.safeParse(req.body ?? {});
      if (!id.success || !body.success) throw new ManagementError(400, 'invalid_request');
      const book = await store.book(id.data);
      if (book === null) throw new ManagementError(404, 'book_not_found');
      const version = await storePicture('audiobook', id.data, await fetchCoverUrl(body.data.url));
      res.json(await setManualCover('audiobook', id.data, body.data.url, version, null));
    }).catch(next);
  });

  // Upload a book's cover (#410): checked by content, not by file name —
  // an upload that is not a picture answers 415 whatever it is named, and
  // SVG is no picture here (#644's ffmpeg draws only raster formats).
  router.post('/covers/:bookId/upload', uploadBody, (req, res, next) => {
    answer(res, async () => {
      const id = ID_SCHEMA.safeParse(req.params.bookId);
      if (!id.success) throw new ManagementError(400, 'invalid_request');
      const book = await store.book(id.data);
      if (book === null) throw new ManagementError(404, 'book_not_found');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new ManagementError(400, 'invalid_request');
      }
      const version = await storePicture('audiobook', id.data, req.body);
      res.json(await setManualCover('audiobook', id.data, 'upload', version, null));
    }).catch(next);
  });

  // Remove a book's cover (#410): the row and the picture's files go at
  // once. What the folder, the audio or the provider would give on their
  // own comes back on the artwork job's run — which the removal starts, so
  // the automatic cover does not wait the six hours the job's own schedule
  // allows (#826 review); a removed hand cover is not a lock against them.
  router.delete('/covers/:bookId', (req, res, next) => {
    answer(res, async () => {
      const id = ID_SCHEMA.safeParse(req.params.bookId);
      if (!id.success) throw new ManagementError(400, 'invalid_request');
      const book = await store.book(id.data);
      if (book === null) throw new ManagementError(404, 'book_not_found');
      await cache.remove({ kind: 'audiobook', titleId: id.data, type: 'cover' });
      await store.removeCover('audiobook', id.data);
      void startArtwork();
      res.status(204).end();
    }).catch(next);
  });

  // ------------------------------------------------------------ author images

  // Pick an author's image from the provider's results (#410): the ASIN is
  // required — an author row carries none of its own until #409's matching
  // stores one.
  router.put('/authors/:authorId/cover', (req, res, next) => {
    answer(res, async () => {
      const id = ID_SCHEMA.safeParse(req.params.authorId);
      const body = AUDIOBOOK_AUTHOR_COVER_PICK_REQUEST.safeParse(req.body ?? {});
      if (!id.success || !body.success) throw new ManagementError(400, 'invalid_request');
      const author = await store.author(id.data);
      if (author === null) throw new ManagementError(404, 'author_not_found');
      const region = body.data.region ?? (await settings.get()).metadataRegion;
      const address = (await provider.getAuthor(body.data.asin, region)).imageUrl;
      if (address === null) throw new ManagementError(404, 'no_cover');
      const version = await storePicture('audiobookAuthor', id.data, await fetchCoverUrl(address));
      res.json(
        await setManualCover(
          'audiobookAuthor',
          id.data,
          'provider',
          version,
          JSON.stringify({ from: 'audnexus', asin: body.data.asin }),
        ),
      );
    }).catch(next);
  });

  // Upload an author's image (#410), checked by content like a book's.
  router.post('/authors/:authorId/cover/upload', uploadBody, (req, res, next) => {
    answer(res, async () => {
      const id = ID_SCHEMA.safeParse(req.params.authorId);
      if (!id.success) throw new ManagementError(400, 'invalid_request');
      const author = await store.author(id.data);
      if (author === null) throw new ManagementError(404, 'author_not_found');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new ManagementError(400, 'invalid_request');
      }
      const version = await storePicture('audiobookAuthor', id.data, req.body);
      res.json(await setManualCover('audiobookAuthor', id.data, 'upload', version, null));
    }).catch(next);
  });

  // Remove an author's image (#410), row and files at once — and the
  // artwork job starts, the way the book's removal does (#826 review).
  router.delete('/authors/:authorId/cover', (req, res, next) => {
    answer(res, async () => {
      const id = ID_SCHEMA.safeParse(req.params.authorId);
      if (!id.success) throw new ManagementError(400, 'invalid_request');
      const author = await store.author(id.data);
      if (author === null) throw new ManagementError(404, 'author_not_found');
      await cache.remove({ kind: 'audiobookAuthor', titleId: id.data, type: 'cover' });
      await store.removeCover('audiobookAuthor', id.data);
      void startArtwork();
      res.status(204).end();
    }).catch(next);
  });

  return router;
}