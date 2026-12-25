/**
 * The add-request service (M16 slice D1, issue #218): the request half of
 * the MCP tool loop — tracking a provider item that no media-server sync
 * or import has ever seen as a monitored library row. add_series and
 * add_movie share this orchestration; slice D2 (#219) extends it to the
 * music and books add tools.
 *
 * The decisions recorded on #218 before the code carry the shape:
 * defaults-only inputs (no root folder or quality profile — a null
 * profile falls back to the module default and the import pipeline
 * resolves a home when files arrive), idempotent re-adds (an existing
 * provider id answers the tracked row with created: false and no re-seed —
 * the metadata refresh sweep is the backstop that updates the row from
 * there), and admin-only gating enforced at the tool layer from the
 * caller context, not here.
 *
 * Provider failures (TvMetadataError / MovieMetadataError) propagate
 * untouched — the tool layer maps them to static reason codes exactly the
 * way the search_metadata tool does. Anything else that escapes reaches
 * the tool guard (log + internal_error).
 */
import {
  refreshTrackedSeries,
  type TvAddStore,
  type TvMetadataProvider,
  type TvRefreshStore,
  type TvSeriesDetailRow,
  type TvSeriesStore,
} from '@mediarr/module-tv';
import {
  toReleaseYear,
  type MovieAddStore,
  type MovieDetailRow,
  type MovieLibraryStore,
  type MovieMetadataProvider,
  type MovieRefreshStore,
} from '@mediarr/module-movies';
import type { Logger } from '../lib/logger.js';

/** An add-tool input: the provider id, plus an optional display-title override. */
export interface AddRequestInput {
  tmdbId: number;
  /** The tracked display title; defaults to the provider's title. */
  title?: string;
}

export type AddSeriesOutcome =
  | { status: 'provider_not_configured' }
  | { status: 'not_found' }
  /** The item is tracked; created is false when this call found it. */
  | { status: 'tracked'; created: boolean; detail: TvSeriesDetailRow };

export type AddMovieOutcome =
  | { status: 'provider_not_configured' }
  | { status: 'not_found' }
  | { status: 'tracked'; created: boolean; detail: MovieDetailRow };

export interface AddRequestService {
  addSeries(input: AddRequestInput): Promise<AddSeriesOutcome>;
  addMovie(input: AddRequestInput): Promise<AddMovieOutcome>;
}

export interface AddRequestDeps {
  tvMetadataProvider: TvMetadataProvider | null;
  movieMetadataProvider: MovieMetadataProvider | null;
  tvAddStore: TvAddStore;
  /** The refresh store the seeding runs through — the sweep's one implementation. */
  tvRefreshStore: TvRefreshStore;
  movieAddStore: MovieAddStore;
  /** The refresh store whose collection lookup/creation the movie flow reuses. */
  movieRefreshStore: MovieRefreshStore;
  tvSeriesStore: Pick<TvSeriesStore, 'getSeriesDetail'>;
  movieLibraryStore: Pick<MovieLibraryStore, 'getMovie'>;
  logger: Logger;
}

export function createAddRequestService(deps: AddRequestDeps): AddRequestService {
  return {
    async addSeries(input) {
      const provider = deps.tvMetadataProvider;
      if (provider === null) {
        return { status: 'provider_not_configured' };
      }
      // Idempotent re-add: a tracked provider id answers the existing row —
      // no insert, no re-seed. The refresh sweep updates the row from here
      // on (it is monitored and identified), so a gap left by a failed
      // earlier add fills itself.
      const existing = await deps.tvAddStore.findByTmdbId(input.tmdbId);
      if (existing !== null) {
        const detail = await deps.tvSeriesStore.getSeriesDetail(existing.id, new Date());
        if (detail !== null) {
          return { status: 'tracked', created: false, detail };
        }
        // The row vanished between the lookup and the detail read (a delete
        // raced this add) — fall through; the insert's conflict check keeps
        // the outcome honest.
      }
      const meta = await provider.getSeries(input.tmdbId);
      if (meta === null) {
        return { status: 'not_found' };
      }
      const inserted = await deps.tvAddStore.insertTracked({
        tmdbId: input.tmdbId,
        title: input.title ?? meta.title,
      });
      if (inserted === null) {
        // A concurrent add won the unique index — answer the winner's row.
        const winner = await deps.tvAddStore.findByTmdbId(input.tmdbId);
        if (winner === null) {
          throw new Error('add_series insert conflicted with no winning row');
        }
        const detail = await deps.tvSeriesStore.getSeriesDetail(winner.id, new Date());
        if (detail === null) {
          throw new Error('add_series winning row vanished before the detail read');
        }
        return { status: 'tracked', created: false, detail };
      }
      // Seed seasons and episodes through the sweep's one implementation,
      // so an added series carries the same episode tracking as a synced
      // one: provider rows marked, specials unmonitored, air dates in.
      const counts = await refreshTrackedSeries(deps.tvRefreshStore, provider, {
        id: inserted.id,
        tmdbId: input.tmdbId,
      });
      if (counts === null) {
        // The provider's state changed between the two calls — the row
        // stands and the sweep retries; log the anomaly, never fail the add.
        deps.logger.warn(
          { tmdbId: input.tmdbId },
          'add_series: provider dropped the series between lookup and seeding',
        );
      }
      const detail = await deps.tvSeriesStore.getSeriesDetail(inserted.id, new Date());
      if (detail === null) {
        // The row was just inserted — a null detail is a broken read, not a
        // user state; the same stance as the stores' "insert returned no row".
        throw new Error('add_series: detail read returned no row after insert');
      }
      return { status: 'tracked', created: true, detail };
    },

    async addMovie(input) {
      const provider = deps.movieMetadataProvider;
      if (provider === null) {
        return { status: 'provider_not_configured' };
      }
      const existing = await deps.movieAddStore.findByTmdbId(input.tmdbId);
      if (existing !== null) {
        const detail = await deps.movieLibraryStore.getMovie(existing.id);
        if (detail !== null) {
          return { status: 'tracked', created: false, detail };
        }
        // Same vanishing-row fall-through as add_series.
      }
      const meta = await provider.getMovie(input.tmdbId);
      if (meta === null) {
        return { status: 'not_found' };
      }
      // Franchise link: the refresh sweep's resolution rule (find, else
      // create), so an added movie lands in its collection immediately.
      let collectionId: string | null = null;
      if (meta.collection !== null) {
        const found = await deps.movieRefreshStore.findCollectionByTmdbId(
          meta.collection.tmdbId,
        );
        const collection =
          found ??
          (await deps.movieRefreshStore.createCollection({
            tmdbId: meta.collection.tmdbId,
            name: meta.collection.name,
          }));
        collectionId = collection.id;
      }
      const inserted = await deps.movieAddStore.insertTracked({
        tmdbId: input.tmdbId,
        title: input.title ?? meta.title,
        // Provider-derived here — the same backfill rule the movie refresh
        // uses; a filename or server year wins later (#144).
        year: toReleaseYear(meta.releaseDate),
        overview: meta.overview,
        posterUrl: meta.posterUrl,
        collectionId,
      });
      if (inserted === null) {
        const winner = await deps.movieAddStore.findByTmdbId(input.tmdbId);
        if (winner === null) {
          throw new Error('add_movie insert conflicted with no winning row');
        }
        const detail = await deps.movieLibraryStore.getMovie(winner.id);
        if (detail === null) {
          throw new Error('add_movie winning row vanished before the detail read');
        }
        return { status: 'tracked', created: false, detail };
      }
      const detail = await deps.movieLibraryStore.getMovie(inserted.id);
      if (detail === null) {
        throw new Error('add_movie: detail read returned no row after insert');
      }
      return { status: 'tracked', created: true, detail };
    },
  };
}