/**
 * The manage service (M16 slice E, issue #220): the management half of
 * the MCP tool loop — the library toggles, the quality-profile
 * assignments and the admin job triggers.
 *
 * The decisions recorded on #220 before the code carry the shape: reuse,
 * not reimplementation. The toggles go through the four management
 * services the REST routes mount (the monitoredToggle factory); the
 * assignments through the four per-module QualityProfileService instances
 * (#205) — whose assignEntityProfile validates the entity and the profile
 * and fires the best-effort regrade enqueue, so the job parity the
 * acceptance criteria ask for is structural, not reimplemented; and the
 * triggers through the exact trigger factories the REST routes mount,
 * over the same enqueueJob, so the dedupe semantics are identical
 * (imports: fixed dedupe id + keepLastIfActive; refresh/regrade: fixed
 * job ids).
 *
 * The services' static errors (ManagementError, QualityProfileError)
 * propagate untouched — the tool layer maps them to reason codes the same
 * way it maps the metadata-provider errors. The entity kinds are the six
 * the REST API toggles (series, movie, artist, album, author, book);
 * edition-level monitoring has no schema support (book_editions carries
 * no monitored column). Profile assignment covers the four assignable
 * entities: music assigns per artist and books per author — the units
 * those modules grade.
 */
import type { JobName } from '@mediarr/queue';
import type { BookQuality, MusicQuality, TvQuality } from '@mediarr/shared';
import { ManagementError } from '../management/service.js';
import { createBooksImportTrigger } from '../books-import/routes.js';
import type { BookManagementService } from '../books-management/service.js';
import { createMoviesImportTrigger } from '../movies-import/routes.js';
import type { MovieManagementService } from '../movie-management/service.js';
import { createMoviesMetadataRefreshTrigger } from '../movies-refresh/routes.js';
import { createMusicImportTrigger } from '../music-import/routes.js';
import type { MusicManagementService } from '../music-management/service.js';
import type { QualityProfileService } from '../quality-profiles/service.js';
import { createRegradeTrigger } from '../regrade/routes.js';
import { createTvImportTrigger } from '../tv-import/routes.js';
import { createTvMetadataRefreshTrigger } from '../tv-refresh/routes.js';
import type { TvSeriesService } from '../tv-series/service.js';

/** The media modules the manage surface covers — the tracked four. */
export type ManageModule = 'tv' | 'movies' | 'music' | 'books';

/** The modules that carry a metadata-refresh job (#103/#36). */
export type RefreshModule = Extract<ManageModule, 'tv' | 'movies'>;

/** The six entity kinds set_monitored toggles (#220). */
export type ManageEntity = 'series' | 'movie' | 'artist' | 'album' | 'author' | 'book';

/** The entities quality profiles assign to (#205). */
export type ProfileEntity = 'series' | 'movie' | 'artist' | 'author';

/**
 * The enqueue shape the trigger factories need. The server's queue
 * adapter satisfies it, exactly as the REST mounts' do — which is what
 * makes the triggers' job identity identical to the REST triggers'.
 */
export type ManageEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: {
    jobId?: string;
    deduplication?: { id: string; keepLastIfActive?: boolean };
    removeOnComplete?: boolean;
    removeOnFail?: boolean;
  },
) => Promise<string>;

/**
 * One quality profile as the list tool answers it: the wire shape every
 * module's profile DTO shares, with the criteria left loose — the tool
 * layer validates them against the module's own DTO schema.
 */
export interface McpQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: unknown[];
  upgradeAllowed: boolean;
  createdAt: string;
}

export interface McpManageServiceDeps {
  tvSeries: Pick<TvSeriesService, 'setSeriesMonitored'>;
  movies: Pick<MovieManagementService, 'setMovieMonitored'>;
  music: Pick<MusicManagementService, 'setArtistMonitored' | 'setAlbumMonitored'>;
  books: Pick<BookManagementService, 'setAuthorMonitored' | 'setBookMonitored'>;
  qualityProfiles: {
    tv: Pick<QualityProfileService<TvQuality, 'seriesId'>, 'assignEntityProfile' | 'list'>;
    movies: Pick<QualityProfileService<TvQuality, 'movieId'>, 'assignEntityProfile' | 'list'>;
    music: Pick<QualityProfileService<MusicQuality, 'artistId'>, 'assignEntityProfile' | 'list'>;
    books: Pick<QualityProfileService<BookQuality, 'authorId'>, 'assignEntityProfile' | 'list'>;
  };
  enqueueJob: ManageEnqueue;
  /**
   * False without a TMDB API key — the refresh triggers answer
   * provider_not_configured, the REST routes' 503: the job would be a
   * no-op. TV and movies share the one key.
   */
  metadataRefreshConfigured: boolean;
}

export interface McpManageService {
  /** Toggles one entity's monitored flag; the services' 404 codes ride the throw. */
  setMonitored(entity: ManageEntity, id: string, monitored: boolean): Promise<void>;
  /**
   * Assigns one entity's quality profile — null resets it to the module's
   * default. The #205 service fires the module's regrade sweep with it.
   */
  assignQualityProfile(
    entity: ProfileEntity,
    id: string,
    profileId: string | null,
  ): Promise<string | null>;
  listQualityProfiles(module: ManageModule): Promise<McpQualityProfileRow[]>;
  /** Queues the module's library-import job; answers the job id that will run. */
  triggerImport(module: ManageModule): Promise<string>;
  /** Queues the module's metadata-refresh job; provider-gated like the REST route. */
  triggerMetadataRefresh(module: RefreshModule): Promise<string>;
  /** Queues the module's re-grade job; answers the job id that will run. */
  triggerRegrade(module: ManageModule): Promise<string>;
}

/**
 * Builds the manage service over the REST surface's own services and
 * trigger factories. The trigger closures are built once — the factories
 * are pure over the enqueue — so a call only enqueues.
 */
export function createMcpManageService(deps: McpManageServiceDeps): McpManageService {
  const importTriggers: Record<ManageModule, () => Promise<string>> = {
    tv: createTvImportTrigger(deps.enqueueJob),
    movies: createMoviesImportTrigger(deps.enqueueJob),
    music: createMusicImportTrigger(deps.enqueueJob),
    books: createBooksImportTrigger(deps.enqueueJob),
  };
  const refreshTriggers: Record<RefreshModule, () => Promise<string>> = {
    tv: createTvMetadataRefreshTrigger(deps.enqueueJob),
    movies: createMoviesMetadataRefreshTrigger(deps.enqueueJob),
  };
  const regradeTriggers: Record<ManageModule, () => Promise<string>> = {
    tv: createRegradeTrigger('tv', deps.enqueueJob),
    movies: createRegradeTrigger('movies', deps.enqueueJob),
    music: createRegradeTrigger('music', deps.enqueueJob),
    books: createRegradeTrigger('books', deps.enqueueJob),
  };

  return {
    async setMonitored(entity, id, monitored) {
      switch (entity) {
        case 'series':
          await deps.tvSeries.setSeriesMonitored(id, monitored);
          return;
        case 'movie':
          await deps.movies.setMovieMonitored(id, monitored);
          return;
        case 'artist':
          await deps.music.setArtistMonitored(id, monitored);
          return;
        case 'album':
          await deps.music.setAlbumMonitored(id, monitored);
          return;
        case 'author':
          await deps.books.setAuthorMonitored(id, monitored);
          return;
        case 'book':
          await deps.books.setBookMonitored(id, monitored);
          return;
      }
    },

    async assignQualityProfile(entity, id, profileId) {
      switch (entity) {
        case 'series':
          return (await deps.qualityProfiles.tv.assignEntityProfile(id, profileId)).profileId;
        case 'movie':
          return (await deps.qualityProfiles.movies.assignEntityProfile(id, profileId)).profileId;
        case 'artist':
          return (await deps.qualityProfiles.music.assignEntityProfile(id, profileId)).profileId;
        case 'author':
          return (await deps.qualityProfiles.books.assignEntityProfile(id, profileId)).profileId;
      }
    },

    async listQualityProfiles(module) {
      switch (module) {
        case 'tv':
          return deps.qualityProfiles.tv.list();
        case 'movies':
          return deps.qualityProfiles.movies.list();
        case 'music':
          return deps.qualityProfiles.music.list();
        case 'books':
          return deps.qualityProfiles.books.list();
      }
    },

    async triggerImport(module) {
      switch (module) {
        case 'tv':
          return importTriggers.tv();
        case 'movies':
          return importTriggers.movies();
        case 'music':
          return importTriggers.music();
        case 'books':
          return importTriggers.books();
      }
    },

    async triggerMetadataRefresh(module) {
      if (!deps.metadataRefreshConfigured) {
        // The REST route's 503, as the service's static error: without a
        // TMDB key the refresh job would scan the library and change
        // nothing.
        throw new ManagementError(503, 'provider_not_configured');
      }
      switch (module) {
        case 'tv':
          return refreshTriggers.tv();
        case 'movies':
          return refreshTriggers.movies();
      }
    },

    async triggerRegrade(module) {
      switch (module) {
        case 'tv':
          return regradeTriggers.tv();
        case 'movies':
          return regradeTriggers.movies();
        case 'music':
          return regradeTriggers.music();
        case 'books':
          return regradeTriggers.books();
      }
    },
  };
}