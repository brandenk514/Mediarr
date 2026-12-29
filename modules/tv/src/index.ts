import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  readListQuery,
  totalOf,
  type MediarrModule,
  type ModuleContext,
} from '@mediarr/module-api';
import {
  ERROR_RESPONSE,
  TV_CALENDAR_RESPONSE_DTO,
  TV_MISSING_RESPONSE_DTO,
  TV_SERIES_DETAIL_DTO,
  TV_SERIES_LIST_RESPONSE_DTO,
  TV_SERIES_SEASON_DTO,
  TV_SERIES_SUMMARY_DTO,
  TV_WANTED_RESPONSE_DTO,
} from '@mediarr/shared';
import {
  TvMetadataError,
  type TvMetadataErrorReason,
  type TvMetadataProvider,
} from './metadata/types.js';
import {
  createTvCalendarStore,
  toCalendarEpisodeDto,
  toMissingEpisodeDto,
  type TvCalendarStore,
} from './calendar/store.js';
import { parseCalendarWindow } from './calendar/window.js';
import {
  createTvUpgradeStore,
  toUpgradeCandidateDto,
  type TvUpgradeStore,
} from './quality/upgrade-store.js';
import {
  createTvSeriesStore,
  toSeasonDto,
  toSeriesDetailDto,
  toSeriesListItemDto,
  toSeriesSummaryDto,
  type TvSeriesStore,
} from './series/store.js';

export {
  runTvImport,
  type TvImportOptions,
  type TvImportSummary,
  type TvUnparsedReason,
} from './import/engine.js';
export {
  createTvImportStore,
  type TvEpisodeFileLinkWrite,
  type TvEpisodeWrite,
  type TvImportItemRow,
  type TvImportStore,
  type TvSeriesRow,
} from './import/store.js';
export {
  parseEpisodePath,
  parseQuality,
  parseSeriesTitle,
  type FilenameParseResult,
} from './import/filename.js';
export { linkImportedEpisodeFile, type ImportedEpisodeFileLink } from './import/link.js';
export {
  createTvIdentifier,
  type TvIdentifyDeps,
  type TvIdentifyOutcome,
  type TvLibraryFile,
  type TvSeriesIds,
  type TvSeriesNfo,
} from './import/identify.js';
export { createTvIdentifyStore, type TvIdentifyStore } from './import/identify-store.js';
export { replaceSeriesTmdbId, type TvTmdbReplaceOutcome } from './series/replace-tmdb-id.js';
export { isUpgrade, meetsProfile, qualityRank } from './quality/grade.js';
export { runTvRegrade, type TvRegradeSummary } from './quality/regrade.js';
export {
  createTvRegradeStore,
  type TvRegradeEpisodeRow,
  type TvRegradeStore,
} from './quality/regrade-store.js';
export {
  renderEpisodeFileName,
  type EpisodeNamingInput,
} from './naming/format.js';
export {
  createTvCalendarStore,
  parseEpisodeQuality,
  toCalendarEpisodeDto,
  tvMissingEpisodes,
  tvTrackedEpisodes,
  type TvCalendarEpisodeRow,
  type TvMissingEpisodeRow,
  type TvCalendarStore,
} from './calendar/store.js';
export { hasFile, tvEpisodeHasFile, type EpisodeFileSlots } from './library/has-file.js';
export {
  CALENDAR_WINDOW_MAX_DAYS,
  parseCalendarWindow,
  type CalendarWindowResult,
} from './calendar/window.js';
export {
  createTvSeriesStore,
  pickBestQuality,
  toSeasonDto,
  toSeriesDetailDto,
  toSeriesListItemDto,
  toSeriesSummaryDto,
  type TvSeasonEpisodeRow,
  type TvSeriesDetailEpisodeRow,
  type TvSeriesDetailRow,
  type TvSeriesEpisodeStatRow,
  type TvSeriesLibraryEntry,
  type TvSeriesLibraryRow,
  type TvSeriesStore,
  type TvSeriesSummaryRow,
} from './series/store.js';
export { createTmdbClient } from './metadata/tmdb.js';
export {
  pickUnambiguousMatch,
  refreshTrackedSeries,
  runTvMetadataRefresh,
  toAirDate,
  type TvSeriesRefreshCounts,
  type TvMetadataRefreshSummary,
} from './metadata/refresh.js';
export {
  createTvAddStore,
  type TvAddStore,
  type TvTrackedSeriesInsert,
} from './series/add-store.js';
export {
  createTvRefreshStore,
  type TvEpisodeMetadataWrite,
  type TvRefreshEpisodeRow,
  type TvRefreshSeriesRow,
  type TvRefreshStore,
  type TvUnmatchedSeriesRow,
} from './metadata/refresh-store.js';
export { TvMetadataError } from './metadata/types.js';
export type {
  TvIdentifyProvider,
  TvMetadataErrorReason,
  TvMetadataProvider,
  TvSeriesMatch,
} from './metadata/types.js';

export interface TvModuleOptions {
  /**
   * The metadata provider — the server injects the shared TMDB client it
   * builds once per process (issue #340); tests inject a fake without
   * touching the network. Optional: without one the metadata routes answer
   * 503 provider_not_configured and everything else keeps working.
   */
  metadataProvider?: TvMetadataProvider;
  /** Test seam: use this store instead of querying ctx.db (issue #102). */
  calendarStore?: TvCalendarStore;
  /** Test seam: use this store instead of querying ctx.db (issue #593). */
  upgradeStore?: TvUpgradeStore;
  /** Test seam: use this store instead of querying ctx.db (issue #123). */
  seriesStore?: TvSeriesStore;
}

// Provider failures are upstream problems, not client errors — except a
// missing series (404) and quota pressure (429), which the caller can act on.
const STATUS_BY_REASON: Record<TvMetadataErrorReason, number> = {
  not_found: 404,
  rate_limited: 429,
  unauthorized: 502,
  upstream: 502,
  timeout: 502,
  unreachable: 502,
  invalid_response: 502,
};

const SEARCH_QUERY_SCHEMA = z.string().trim().min(1).max(100);
const TMDB_ID_SCHEMA = z.coerce.number().int().positive().max(2_147_483_647);
const SEASON_NUMBER_SCHEMA = z.coerce.number().int().min(0).max(100);
const SERIES_ID_SCHEMA = z.string().uuid();
// A season of the library: some shows number theirs by year.
const TRACKED_SEASON_SCHEMA = z.coerce.number().int().min(0).max(2_147_483_647);

// Matches the shared INDEXER_SEARCH_REQUEST bounds (issue #78).
const RELEASE_SEARCH_SCHEMA = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().positive().max(100).optional(),
});

/**
 * Creates the TV module. The metadata provider is injected (issue #340):
 * the server builds one shared TMDB transport per process and the module
 * routes ride it, alongside the worker's refresh job and the MCP tools;
 * tests inject a fake without touching the network.
 */
export function createTvModule(options: TvModuleOptions = {}): MediarrModule {
  const provider: TvMetadataProvider | null = options.metadataProvider ?? null;

  function requireProvider(res: Response): TvMetadataProvider | null {
    if (provider) return provider;
    res.status(503).json(ERROR_RESPONSE.parse({ error: 'provider_not_configured' }));
    return null;
  }

  function respondError(res: Response, reason: TvMetadataErrorReason): void {
    // eslint-disable-next-line security/detect-object-injection -- reason is a TvMetadataErrorReason union member, never user input
    res.status(STATUS_BY_REASON[reason]).json(ERROR_RESPONSE.parse({ error: reason }));
  }

  async function run(res: Response, work: (p: TvMetadataProvider) => Promise<unknown>): Promise<void> {
    const active = requireProvider(res);
    if (!active) return;
    try {
      const result = await work(active);
      res.json(result);
    } catch (error) {
      if (error instanceof TvMetadataError) {
        respondError(res, error.reason);
        return;
      }
      // Unknown failures propagate to the server's error handler, which
      // logs and answers a static internal_error.
      throw error;
    }
  }

  function badRequest(res: Response, error: string): void {
    res.status(400).json(ERROR_RESPONSE.parse({ error }));
  }

  return {
    descriptor: {
      id: 'tv',
      name: 'TV',
      description:
        'Series and episode tracking — the Sonarr-equivalent module. Library import, calendar and missing episodes, TMDB metadata and release search.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      const calendar = options.calendarStore ?? createTvCalendarStore(ctx.db);
      const upgrades = options.upgradeStore ?? createTvUpgradeStore(ctx.db);
      const series = options.seriesStore ?? createTvSeriesStore(ctx.db);

      // Calendar + missing episodes (issue #102): read-only views over the
      // tracked library, so any signed-in user may query them.
      router.get('/calendar', async (req: Request, res: Response) => {
        const parsed = parseCalendarWindow(req.query as { start?: unknown; end?: unknown });
        if (!parsed.ok) {
          badRequest(res, parsed.error);
          return;
        }
        const rows = await calendar.listEpisodesInWindow(parsed.start, parsed.end);
        res.json(
          TV_CALENDAR_RESPONSE_DTO.parse({
            start: parsed.startEcho,
            end: parsed.endEcho,
            episodes: rows.map(toCalendarEpisodeDto),
          }),
        );
      });

      router.get('/missing', async (req: Request, res: Response) => {
        const query = readListQuery(req, res);
        if (query === null) return;
        const now = new Date();
        const rows = await calendar.listMissingEpisodes(now, query);
        const total = await totalOf(rows, query, () => calendar.countMissingEpisodes(now, query.q));
        res.json(
          TV_MISSING_RESPONSE_DTO.parse({ episodes: rows.map(toMissingEpisodeDto), total }),
        );
      });

      // Episodes with a file below their profile's cutoff (issue #593), the
      // counterpart of the other modules' /wanted.
      router.get('/wanted', async (req: Request, res: Response) => {
        const query = readListQuery(req, res);
        if (query === null) return;
        const { rows, count } = await upgrades.listUpgradeCandidates(query);
        res.json(
          TV_WANTED_RESPONSE_DTO.parse({
            upgradeCandidates: rows.map(toUpgradeCandidateDto),
            upgradeCandidatesTotal: await totalOf(rows, query, count),
          }),
        );
      });

      // Series library reads (issue #123): the grid/list and detail surfaces
      // the web UI consumes. Read-only views over the tracked library, so —
      // like calendar/missing — any signed-in user may query them. Mutations
      // (monitored toggle, manual identify) are admin-only under /api/v1/tv.
      router.get('/series', async (req: Request, res: Response) => {
        const query = readListQuery(req, res);
        if (query === null) return;
        const rows = await series.listSeries(new Date(), query);
        res.json(
          TV_SERIES_LIST_RESPONSE_DTO.parse({
            series: rows.map((row) => toSeriesListItemDto(row)),
            total: await totalOf(rows, query, () => series.countSeries(query.q)),
          }),
        );
      });

      router.get('/series/:id', async (req: Request, res: Response) => {
        const parsed = SERIES_ID_SCHEMA.safeParse(req.params.id);
        if (!parsed.success) {
          badRequest(res, 'invalid_series_id');
          return;
        }
        const detail = await series.getSeriesDetail(parsed.data, new Date());
        if (detail === null) {
          res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
          return;
        }
        res.json(TV_SERIES_DETAIL_DTO.parse(toSeriesDetailDto(detail)));
      });

      // The same series in parts (issue #590): its seasons counted, and the
      // episodes of one season at a time.
      router.get('/series/:id/summary', async (req: Request, res: Response) => {
        const parsed = SERIES_ID_SCHEMA.safeParse(req.params.id);
        if (!parsed.success) {
          badRequest(res, 'invalid_series_id');
          return;
        }
        const summary = await series.getSeriesSummary(parsed.data, new Date());
        if (summary === null) {
          res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
          return;
        }
        res.json(TV_SERIES_SUMMARY_DTO.parse(toSeriesSummaryDto(summary)));
      });

      router.get('/series/:id/seasons/:season', async (req: Request, res: Response) => {
        const id = SERIES_ID_SCHEMA.safeParse(req.params.id);
        const season = TRACKED_SEASON_SCHEMA.safeParse(req.params.season);
        if (!id.success || !season.success) {
          badRequest(res, id.success ? 'invalid_season' : 'invalid_series_id');
          return;
        }
        const now = new Date();
        const episodes = await series.listSeasonEpisodes(id.data, season.data, now);
        if (episodes.length === 0) {
          res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
          return;
        }
        res.json(TV_SERIES_SEASON_DTO.parse(toSeasonDto(season.data, episodes, now)));
      });

      // Handlers are async so Express 5 forwards unexpected rejections to
      // the server's error handler (static internal_error).
      router.get('/metadata/search', async (req: Request, res: Response) => {
        const parsed = SEARCH_QUERY_SCHEMA.safeParse(req.query.q);
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        await run(res, (p) => p.searchSeries(parsed.data));
      });

      router.get('/metadata/series/:tmdbId', async (req: Request, res: Response) => {
        const parsed = TMDB_ID_SCHEMA.safeParse(req.params.tmdbId);
        if (!parsed.success) {
          badRequest(res, 'invalid_series_id');
          return;
        }
        await run(res, async (p) => {
          const series = await p.getSeries(parsed.data);
          if (series === null) {
            throw new TvMetadataError('not_found');
          }
          return series;
        });
      });

      router.get('/metadata/series/:tmdbId/episodes', async (req: Request, res: Response) => {
        const id = TMDB_ID_SCHEMA.safeParse(req.params.tmdbId);
        const season = SEASON_NUMBER_SCHEMA.safeParse(req.query.season);
        if (!id.success || !season.success) {
          badRequest(res, id.success ? 'invalid_season' : 'invalid_series_id');
          return;
        }
        await run(res, (p) => p.getSeasonEpisodes(id.data, season.data));
      });

      // Release search through the indexer search service (issue #78): the
      // in-process equivalent of Prowlarr's app sync. Like the other module
      // reads, any signed-in user may query it; without the capability
      // wired the route answers 503. Grabbing shipped with M10.
      router.get('/releases/search', async (req: Request, res: Response) => {
        const indexerSearch = ctx.indexerSearch;
        if (!indexerSearch) {
          res.status(503).json(ERROR_RESPONSE.parse({ error: 'indexer_search_unavailable' }));
          return;
        }
        const parsed = RELEASE_SEARCH_SCHEMA.safeParse({
          query: req.query.q,
          limit: req.query.limit,
        });
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        res.json(
          await indexerSearch.search({
            query: parsed.data.query,
            mediaType: 'tv',
            limit: parsed.data.limit,
          }),
        );
      });

      return router;
    },
  };
}