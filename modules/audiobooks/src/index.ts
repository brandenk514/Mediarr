/**
 * The audiobooks module (M24, issue #403): audiobookshelf-parity library
 * management. Slice A lands the file vocabulary the server's media-type
 * rules and the scanner (#404) build on; slice B (#404) adds the folder
 * naming rules and the book grouping the scan runs; slice C (#405) adds
 * the metadata readers — the sidecar parsers, the tag mapping and the
 * chapter merge the read step folds —; slice D (#406) adds the scan-unit
 * rule the folder watcher runs; slice E (#407) adds the online metadata
 * provider — the Audnexus client, the provider interface and the series
 * position cleaning —; slice F (#408) adds the description
 * sanitizer the editing routes write through; the module itself
 * registers with slice I (#411).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { readListQuery, totalOf, type MediarrModule, type ModuleContext } from '@mediarr/module-api';
import {
  AUDIOBOOK_AUTHOR_DETAIL_DTO,
  AUDIOBOOK_AUTHOR_LIST_RESPONSE_DTO,
  AUDIOBOOK_DETAIL_DTO,
  AUDIOBOOK_FILTER_VALUES_DTO,
  AUDIOBOOK_LIST_QUERY,
  AUDIOBOOK_LIST_RESPONSE_DTO,
  AUDIOBOOK_NARRATOR_DETAIL_DTO,
  AUDIOBOOK_NARRATOR_LIST_RESPONSE_DTO,
  AUDIOBOOK_SERIES_DETAIL_DTO,
  AUDIOBOOK_SERIES_LIST_RESPONSE_DTO,
  ERROR_RESPONSE,
} from '@mediarr/shared';
import type { AudiobookListener } from './library/listening.js';
import {
  createAudiobookLibraryStore,
  type AudiobookLibraryStore,
} from './library/store.js';

export {
  AUDIO_EXTENSIONS,
  EBOOK_EXTENSIONS,
  extensionOf,
  IMAGE_EXTENSIONS,
  SIDECAR_EXTENSIONS,
  parseAudiobookFileRole,
} from './file-types.js';
export type { AudiobookNameOptions, AudiobookNameParse } from './folder-name.js';
export { parseAudiobookName, parseDiscFolderName, parseTrackNumber, splitCredits } from './folder-name.js';
export type {
  AudiobookFolderFacts,
  AudiobookGroup,
  AudiobookGroupFile,
  AudiobookGroupOptions,
  AudiobookPlayableFile,
  AudiobookStoredPlayableFile,
} from './grouping.js';
export {
  groupAudiobookFiles,
  orderAudiobookFiles,
  orderAudiobookFilesByStoredOrder,
  parseAudiobookFolderPath,
  parseAudiobookPathNumbers,
} from './grouping.js';
export { audiobookScanUnit } from './scan-unit.js';
export { sanitizeAudiobookDescription } from './sanitize.js';
export { createAudnexusClient } from './metadata/audnexus.js';
export type {
  AudnexusClientOptions,
  AudnexusFetch,
  AudnexusFetchResponse,
} from './metadata/audnexus.js';
export { AudiobookMetadataError } from './metadata/types.js';
export type {
  AudiobookMetadataErrorReason,
  AudiobookMetadataProvider,
} from './metadata/types.js';
export { parseSeriesPosition } from './metadata/series-position.js';
export type {
  AudiobookAudioTagFacts,
} from './reading/audio-tags.js';
export { parseAudiobookAudioTags } from './reading/audio-tags.js';
export type {
  AudiobookChapterInput,
  AudiobookChapterSet,
  AudiobookMetadata,
} from './reading/metadata.js';
export {
  dedupeNames,
  emptyAudiobookMetadata,
  foldAudiobookMetadata,
  parseGenresString,
  parseSeriesString,
} from './reading/metadata.js';
export type { AudiobookFileChapterFacts } from './reading/chapters.js';
export { mergeAudiobookChapters } from './reading/chapters.js';
export type { AudiobookTimelineFile } from './reading/timeline.js';
export { audiobookTimelineFiles } from './reading/timeline.js';
export { findAudiobookSidecars } from './reading/sidecars.js';
export type { AudiobookSidecarPaths } from './reading/sidecars.js';
export { parseAudiobookMetadataJson } from './reading/metadata-json.js';
export { parseAudiobookNfo } from './reading/nfo.js';
export { parseAudiobookOpf } from './reading/opf.js';

export {
  createAudiobookLibraryStore,
  parseAudiobookChapterSourceOrNull,
  toAudiobookAuthorDto,
  toAudiobookChapterDto,
  toAudiobookDto,
  toAudiobookFileDto,
  toAudiobookListDto,
  toAudiobookNarratorDto,
  toAudiobookSeriesCreditDto,
  toAudiobookSeriesDto,
  type AudiobookBookCredits,
  type AudiobookChapterRow,
  type AudiobookFileRow,
  type AudiobookLibraryRow,
  type AudiobookLibraryStore,
  type AudiobookNameRow,
} from './library/store.js';
export { audiobookHasFile } from './library/has-file.js';
export { isListeningTo, type AudiobookListener } from './library/listening.js';

export interface AudiobooksModuleOptions {
  /** Test seam: use this store instead of querying ctx.db (issue #411). */
  libraryStore?: AudiobookLibraryStore;
  /** Who is signed in, for lists by progress (#417); null when nobody is. */
  listener?: (req: Request) => AudiobookListener | null;
}

// Library-row ids are uuids — the same guard the books module puts on its
// book and author ids (#46), and the music module's artist ids (#42).
const ID_SCHEMA = z.string().uuid();

/**
 * Creates the Audiobooks module (M24). Slice I (issue #411) lands the
 * library read surface: the book list with search, filters, sort and
 * paging, the book/author/narrator/series detail reads, the filter values
 * and the recently-added list the Home row consumes (#413 draws it). The
 * library reads are user-scoped like every module's; the scan and the
 * provider wiring live with the server's setup, not here.
 */
export function createAudiobooksModule(options: AudiobooksModuleOptions = {}): MediarrModule {
  function badRequest(res: Response, error: string): void {
    res.status(400).json(ERROR_RESPONSE.parse({ error }));
  }

  function notFound(res: Response): void {
    res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
  }

  return {
    descriptor: {
      id: 'audiobooks',
      name: 'Audiobooks',
      description:
        'Audiobook library tracking — the audiobookshelf-equivalent module. Folder scans, Audnexus metadata and library views.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      // Tests inject a fake store through options; production builds one
      // over the request's db (the module context) — the books module's
      // seam (#45).
      const library = options.libraryStore ?? createAudiobookLibraryStore(ctx.db);

      // The book list (issue #411): search over titles, the linked names,
      // tags and genres; the filters combine; the sort ends in the book's
      // id so pages never overlap. The full query schema, not LIST_QUERY —
      // an unknown sort or filter value is a 400, not a silently ignored
      // parameter.
      router.get('/books', async (req: Request, res: Response) => {
        const parsed = AUDIOBOOK_LIST_QUERY.safeParse(req.query);
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        const query = parsed.data;
        let listener: AudiobookListener | undefined;
        if (query.progress !== undefined || /^(progress|listened)\./.test(query.sort ?? '')) {
          listener = options.listener?.(req) ?? undefined;
          if (listener === undefined) {
            res.status(401).json(ERROR_RESPONSE.parse({ error: 'unauthenticated' }));
            return;
          }
        }
        const books = await library.getBooks(query, listener);
        const total = await totalOf(books, query, () => library.getBookCount(query, listener));
        res.json(AUDIOBOOK_LIST_RESPONSE_DTO.parse({ books, total }));
      });

      router.get('/books/:bookId', async (req: Request, res: Response) => {
        const parsed = ID_SCHEMA.safeParse(req.params.bookId);
        if (!parsed.success) {
          badRequest(res, 'invalid_book_id');
          return;
        }
        const detail = await library.getBook(parsed.data);
        if (detail === null) {
          notFound(res);
          return;
        }
        res.json(AUDIOBOOK_DETAIL_DTO.parse(detail));
      });

      // The author list (issue #411): name order; a search looks at the
      // name only — the book search's name hits are for the books list.
      router.get('/authors', async (req: Request, res: Response) => {
        const query = readListQuery(req, res);
        if (query === null) return;
        const authors = await library.getAuthors(query);
        const total = await totalOf(authors, query, () => library.getAuthorCount(query.q));
        res.json(AUDIOBOOK_AUTHOR_LIST_RESPONSE_DTO.parse({ authors, total }));
      });

      router.get('/authors/:authorId', async (req: Request, res: Response) => {
        const parsed = ID_SCHEMA.safeParse(req.params.authorId);
        if (!parsed.success) {
          badRequest(res, 'invalid_author_id');
          return;
        }
        const query = readListQuery(req, res);
        if (query === null) return;
        const detail = await library.getAuthorWithBooks(parsed.data, query);
        if (detail === null) {
          notFound(res);
          return;
        }
        res.json(AUDIOBOOK_AUTHOR_DETAIL_DTO.parse(detail));
      });

      router.get('/narrators', async (req: Request, res: Response) => {
        const query = readListQuery(req, res);
        if (query === null) return;
        const narrators = await library.getNarrators(query);
        const total = await totalOf(narrators, query, () => library.getNarratorCount(query.q));
        res.json(AUDIOBOOK_NARRATOR_LIST_RESPONSE_DTO.parse({ narrators, total }));
      });

      router.get('/narrators/:narratorId', async (req: Request, res: Response) => {
        const parsed = ID_SCHEMA.safeParse(req.params.narratorId);
        if (!parsed.success) {
          badRequest(res, 'invalid_narrator_id');
          return;
        }
        const query = readListQuery(req, res);
        if (query === null) return;
        const detail = await library.getNarratorWithBooks(parsed.data, query);
        if (detail === null) {
          notFound(res);
          return;
        }
        res.json(AUDIOBOOK_NARRATOR_DETAIL_DTO.parse(detail));
      });

      router.get('/series', async (req: Request, res: Response) => {
        const query = readListQuery(req, res);
        if (query === null) return;
        const series = await library.getSeries(query);
        const total = await totalOf(series, query, () => library.getSeriesCount(query.q));
        res.json(AUDIOBOOK_SERIES_LIST_RESPONSE_DTO.parse({ series, total }));
      });

      router.get('/series/:seriesId', async (req: Request, res: Response) => {
        const parsed = ID_SCHEMA.safeParse(req.params.seriesId);
        if (!parsed.success) {
          badRequest(res, 'invalid_series_id');
          return;
        }
        const query = readListQuery(req, res);
        if (query === null) return;
        const detail = await library.getSeriesWithBooks(parsed.data, query);
        if (detail === null) {
          notFound(res);
          return;
        }
        res.json(AUDIOBOOK_SERIES_DETAIL_DTO.parse(detail));
      });

      // The filter values the library page offers (issue #411): what the
      // library actually holds, not a fixed vocabulary.
      router.get('/filters', async (_req: Request, res: Response) => {
        res.json(AUDIOBOOK_FILTER_VALUES_DTO.parse(await library.getFilterValues()));
      });

      // The newest books with a file (issue #411) — the Home row (#413)
      // consumes it. "Added" is when Mediarr first saw the book: the scan
      // creates the book when it first finds its folder (#404).
      router.get('/recently-added', async (req: Request, res: Response) => {
        const query = readListQuery(req, res);
        if (query === null) return;
        const { books, total } = await library.getRecentlyAdded(query);
        res.json(AUDIOBOOK_LIST_RESPONSE_DTO.parse({ books, total }));
      });

      return router;
    },
  };
}