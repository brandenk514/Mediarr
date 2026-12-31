/**
 * Manage-service tests (M16 slice E, issue #220): the entity/module
 * dispatch over the management and quality-profile services, the static
 * errors passing through untouched for the tool layer to map, and — the
 * acceptance criteria's job-enqueue assertions — the trigger factories'
 * job identity over a fake queue: imports carry the fixed dedupe id and
 * keepLastIfActive through the very options builder the REST triggers use,
 * refresh and regrade carry their fixed job ids.
 */
import { describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import type { TvQualityProfileDto } from '@mediarr/shared';
import {
  BOOKS_IMPORT_DEDUPE_ID,
  MOVIE_IMPORT_DEDUPE_ID,
  MUSIC_IMPORT_DEDUPE_ID,
  TV_IMPORT_DEDUPE_ID,
  moduleImportJobOptions,
} from '../import-jobs.js';
import { ManagementError } from '../management/service.js';
import { QualityProfileError } from '../quality-profiles/service.js';
import { createMcpManageService, type McpManageServiceDeps } from './manage.js';

const SERIES_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const MOVIE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const ARTIST_ID = 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f';
const ALBUM_ID = 'd4e5f6a7-b8c9-4d0e-9f2a-3b4c5d6e7f80';
const AUTHOR_ID = 'f6a7b8c9-d0e1-4f2a-9b4c-5d6e7f8091a2';
const BOOK_ID = 'a7b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3';
const PROFILE_ID = 'e5f6a7b8-c9d0-4e1f-8a3b-4c5d6e7f8091';
const JOB_ID = 'job-1';
const CREATED_AT_ISO = '2026-01-01T00:00:00.000Z';

/** A stored TV profile row in the shape the #205 service's list answers. */
const tvProfileRow: TvQualityProfileDto = {
  id: PROFILE_ID,
  name: 'Any',
  isDefault: true,
  qualities: [{ resolution: '1080p', source: 'web' }],
  upgradeAllowed: true,
  createdAt: CREATED_AT_ISO,
};

/** Neutral stubs: each test overrides the entries it drives. */
function stubDeps(overrides: Partial<McpManageServiceDeps> = {}): McpManageServiceDeps {
  return {
    tvSeries: {
      setSeriesMonitored: async () => ({ seriesId: SERIES_ID, monitored: true }),
    },
    movies: {
      setMovieMonitored: async () => ({ movieId: MOVIE_ID, monitored: true }),
    },
    music: {
      setArtistMonitored: async () => ({ artistId: ARTIST_ID, monitored: true }),
      setAlbumMonitored: async () => ({ albumId: ALBUM_ID, monitored: true }),
    },
    books: {
      setAuthorMonitored: async () => ({ authorId: AUTHOR_ID, monitored: true }),
      setBookMonitored: async () => ({ bookId: BOOK_ID, monitored: true }),
    },
    qualityProfiles: {
      tv: {
        assignEntityProfile: async (_id: string, profileId: string | null) => ({
          seriesId: SERIES_ID,
          profileId,
        }),
        list: async () => [],
      },
      movies: {
        assignEntityProfile: async (_id: string, profileId: string | null) => ({
          movieId: MOVIE_ID,
          profileId,
        }),
        list: async () => [],
      },
      music: {
        assignEntityProfile: async (_id: string, profileId: string | null) => ({
          artistId: ARTIST_ID,
          profileId,
        }),
        list: async () => [],
      },
      books: {
        assignEntityProfile: async (_id: string, profileId: string | null) => ({
          authorId: AUTHOR_ID,
          profileId,
        }),
        list: async () => [],
      },
    },
    enqueueJob: async () => JOB_ID,
    metadataRefreshConfigured: true,
    ...overrides,
  };
}

describe('MCP manage service (issue #220)', () => {
  describe('set_monitored dispatch', () => {
    it('routes each entity kind to its management service', async () => {
      const setSeriesMonitored = vi.fn(async () => ({ seriesId: SERIES_ID, monitored: true }));
      const setMovieMonitored = vi.fn(async () => ({ movieId: MOVIE_ID, monitored: true }));
      const setArtistMonitored = vi.fn(async () => ({ artistId: ARTIST_ID, monitored: true }));
      const setAlbumMonitored = vi.fn(async () => ({ albumId: ALBUM_ID, monitored: true }));
      const setAuthorMonitored = vi.fn(async () => ({ authorId: AUTHOR_ID, monitored: true }));
      const setBookMonitored = vi.fn(async () => ({ bookId: BOOK_ID, monitored: true }));
      const manage = createMcpManageService(
        stubDeps({
          tvSeries: { setSeriesMonitored },
          movies: { setMovieMonitored },
          music: { setArtistMonitored, setAlbumMonitored },
          books: { setAuthorMonitored, setBookMonitored },
        }),
      );

      await manage.setMonitored('series', SERIES_ID, false);
      await manage.setMonitored('movie', MOVIE_ID, false);
      await manage.setMonitored('artist', ARTIST_ID, false);
      await manage.setMonitored('album', ALBUM_ID, false);
      await manage.setMonitored('author', AUTHOR_ID, false);
      await manage.setMonitored('book', BOOK_ID, false);

      expect(setSeriesMonitored).toHaveBeenCalledWith(SERIES_ID, false);
      expect(setMovieMonitored).toHaveBeenCalledWith(MOVIE_ID, false);
      expect(setArtistMonitored).toHaveBeenCalledWith(ARTIST_ID, false);
      expect(setAlbumMonitored).toHaveBeenCalledWith(ALBUM_ID, false);
      expect(setAuthorMonitored).toHaveBeenCalledWith(AUTHOR_ID, false);
      expect(setBookMonitored).toHaveBeenCalledWith(BOOK_ID, false);
    });

    it('propagates the management-service not-found errors untouched', async () => {
      const setAlbumMonitored = vi.fn(async () => {
        throw new ManagementError(404, 'album_not_found');
      });
      const manage = createMcpManageService(
        stubDeps({
          music: {
            setArtistMonitored: async () => ({ artistId: ARTIST_ID, monitored: true }),
            setAlbumMonitored,
          },
        }),
      );

      await expect(manage.setMonitored('album', ALBUM_ID, true)).rejects.toMatchObject({
        status: 404,
        code: 'album_not_found',
      });
    });
  });

  describe('assign_quality_profile dispatch', () => {
    it('routes each assignable entity to its profile service and answers the effective profileId', async () => {
      const assignTv = vi.fn(async (_id: string, profileId: string | null) => ({
        seriesId: SERIES_ID,
        profileId,
      }));
      const assignMovies = vi.fn(async (_id: string, profileId: string | null) => ({
        movieId: MOVIE_ID,
        profileId,
      }));
      const assignMusic = vi.fn(async (_id: string, profileId: string | null) => ({
        artistId: ARTIST_ID,
        profileId,
      }));
      const assignBooks = vi.fn(async (_id: string, profileId: string | null) => ({
        authorId: AUTHOR_ID,
        profileId,
      }));
      const manage = createMcpManageService(
        stubDeps({
          qualityProfiles: {
            tv: { assignEntityProfile: assignTv, list: async () => [] },
            movies: { assignEntityProfile: assignMovies, list: async () => [] },
            music: { assignEntityProfile: assignMusic, list: async () => [] },
            books: { assignEntityProfile: assignBooks, list: async () => [] },
          },
        }),
      );

      expect(await manage.assignQualityProfile('series', SERIES_ID, PROFILE_ID)).toBe(PROFILE_ID);
      expect(assignTv).toHaveBeenCalledWith(SERIES_ID, PROFILE_ID);
      expect(await manage.assignQualityProfile('movie', MOVIE_ID, PROFILE_ID)).toBe(PROFILE_ID);
      expect(assignMovies).toHaveBeenCalledWith(MOVIE_ID, PROFILE_ID);
      expect(await manage.assignQualityProfile('artist', ARTIST_ID, PROFILE_ID)).toBe(PROFILE_ID);
      expect(assignMusic).toHaveBeenCalledWith(ARTIST_ID, PROFILE_ID);
      expect(await manage.assignQualityProfile('author', AUTHOR_ID, PROFILE_ID)).toBe(PROFILE_ID);
      expect(assignBooks).toHaveBeenCalledWith(AUTHOR_ID, PROFILE_ID);

      // A null assignment resets the entity: the service echoes the null back.
      expect(await manage.assignQualityProfile('series', SERIES_ID, null)).toBeNull();
      expect(assignTv).toHaveBeenLastCalledWith(SERIES_ID, null);
    });

    it('propagates the profile-service errors untouched', async () => {
      const assignEntityProfile = vi.fn(async () => {
        throw new QualityProfileError(400, 'unknown_profile');
      });
      const manage = createMcpManageService(
        stubDeps({
          qualityProfiles: {
            tv: { assignEntityProfile, list: async () => [] },
            movies: { assignEntityProfile: async (_id: string, profileId: string | null) => ({ movieId: MOVIE_ID, profileId }), list: async () => [] },
            music: { assignEntityProfile: async (_id: string, profileId: string | null) => ({ artistId: ARTIST_ID, profileId }), list: async () => [] },
            books: { assignEntityProfile: async (_id: string, profileId: string | null) => ({ authorId: AUTHOR_ID, profileId }), list: async () => [] },
          },
        }),
      );

      await expect(
        manage.assignQualityProfile('series', SERIES_ID, 'not-a-profile'),
      ).rejects.toMatchObject({ status: 400, code: 'unknown_profile' });
    });
  });

  describe('list_quality_profiles dispatch', () => {
    it('routes each module to its profile service and passes the rows through', async () => {
      const listTv = vi.fn(async () => [tvProfileRow]);
      const manage = createMcpManageService(
        stubDeps({
          qualityProfiles: {
            tv: {
              assignEntityProfile: async (_id: string, profileId: string | null) => ({
                seriesId: SERIES_ID,
                profileId,
              }),
              list: listTv,
            },
            movies: {
              assignEntityProfile: async (_id: string, profileId: string | null) => ({
                movieId: MOVIE_ID,
                profileId,
              }),
              list: async () => [],
            },
            music: {
              assignEntityProfile: async (_id: string, profileId: string | null) => ({
                artistId: ARTIST_ID,
                profileId,
              }),
              list: async () => [],
            },
            books: {
              assignEntityProfile: async (_id: string, profileId: string | null) => ({
                authorId: AUTHOR_ID,
                profileId,
              }),
              list: async () => [],
            },
          },
        }),
      );

      expect(await manage.listQualityProfiles('tv')).toEqual([tvProfileRow]);
      expect(listTv).toHaveBeenCalledOnce();
      expect(await manage.listQualityProfiles('music')).toEqual([]);
    });
  });

  describe('trigger parity with the REST mounts', () => {
    it('enqueues each module import with the REST path job identity', async () => {
      const enqueueJob = vi.fn(async (): Promise<string> => JOB_ID);
      const manage = createMcpManageService(stubDeps({ enqueueJob }));

      await manage.triggerImport('tv');
      expect(enqueueJob).toHaveBeenCalledWith(
        JOB_NAMES.tvImport,
        {},
        moduleImportJobOptions(TV_IMPORT_DEDUPE_ID),
      );
      await manage.triggerImport('movies');
      expect(enqueueJob).toHaveBeenCalledWith(
        JOB_NAMES.movieImport,
        {},
        moduleImportJobOptions(MOVIE_IMPORT_DEDUPE_ID),
      );
      await manage.triggerImport('music');
      expect(enqueueJob).toHaveBeenCalledWith(
        JOB_NAMES.musicImport,
        {},
        moduleImportJobOptions(MUSIC_IMPORT_DEDUPE_ID),
      );
      await manage.triggerImport('books');
      expect(enqueueJob).toHaveBeenCalledWith(
        JOB_NAMES.booksImport,
        {},
        moduleImportJobOptions(BOOKS_IMPORT_DEDUPE_ID),
      );
      // The fixed dedupe id + keepLastIfActive is the whole point: a trigger
      // meeting a running import collapses into it or queues one follow-up.
      expect(moduleImportJobOptions(TV_IMPORT_DEDUPE_ID)).toEqual({
        deduplication: { id: 'tv-import', keepLastIfActive: true },
        removeOnComplete: true,
        removeOnFail: true,
      });
    });

    it('enqueues each module regrade with its fixed job id', async () => {
      const enqueueJob = vi.fn(async (): Promise<string> => JOB_ID);
      const manage = createMcpManageService(stubDeps({ enqueueJob }));

      await manage.triggerRegrade('tv');
      expect(enqueueJob).toHaveBeenCalledWith(JOB_NAMES.tvRegrade, {}, {
        jobId: 'tv-regrade',
        removeOnComplete: true,
        removeOnFail: true,
      });
      await manage.triggerRegrade('movies');
      expect(enqueueJob).toHaveBeenCalledWith(JOB_NAMES.movieRegrade, {}, {
        jobId: 'movie-regrade',
        removeOnComplete: true,
        removeOnFail: true,
      });
      await manage.triggerRegrade('music');
      expect(enqueueJob).toHaveBeenCalledWith(JOB_NAMES.musicRegrade, {}, {
        jobId: 'music-regrade',
        removeOnComplete: true,
        removeOnFail: true,
      });
      await manage.triggerRegrade('books');
      expect(enqueueJob).toHaveBeenCalledWith(JOB_NAMES.booksRegrade, {}, {
        jobId: 'books-regrade',
        removeOnComplete: true,
        removeOnFail: true,
      });
    });

    it('enqueues the metadata refreshes with their fixed dedupe ids', async () => {
      const enqueueJob = vi.fn(async (): Promise<string> => JOB_ID);
      const manage = createMcpManageService(stubDeps({ enqueueJob }));

      await manage.triggerMetadataRefresh('tv');
      expect(enqueueJob).toHaveBeenCalledWith(JOB_NAMES.tvMetadataRefresh, {}, {
        deduplication: { id: 'tv-metadata-refresh' },
        removeOnComplete: true,
        removeOnFail: true,
      });
      await manage.triggerMetadataRefresh('movies');
      expect(enqueueJob).toHaveBeenCalledWith(JOB_NAMES.movieMetadataRefresh, {}, {
        jobId: 'movie-metadata-refresh',
        removeOnComplete: true,
        removeOnFail: true,
      });
    });

    it('answers provider_not_configured without a TMDB key, without enqueueing', async () => {
      const enqueueJob = vi.fn(async (): Promise<string> => JOB_ID);
      const manage = createMcpManageService(
        stubDeps({ enqueueJob, metadataRefreshConfigured: false }),
      );

      await expect(manage.triggerMetadataRefresh('tv')).rejects.toMatchObject({
        status: 503,
        code: 'provider_not_configured',
      });
      expect(enqueueJob).not.toHaveBeenCalled();
    });
  });
});