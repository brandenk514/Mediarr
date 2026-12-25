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
 * there; only a series whose own seeding was cut short is seeded again),
 * and admin-only gating enforced at the tool layer from the
 * caller context, not here.
 *
 * A library row the provider was never matched to (tmdb_id null) may be the
 * item the add asks for. Tracking it twice would have the wanted sweep
 * download a copy the user owns, so the add gives that row the id when the
 * match is certain and answers title_conflict when it is not.
 *
 * Provider failures (TvMetadataError / MovieMetadataError) before anything
 * is written propagate untouched — the tool layer maps them to static reason codes exactly the
 * way the search_metadata tool does. Anything else that escapes reaches
 * the tool guard (log + internal_error).
 */
import {
  pickUnambiguousMatch,
  refreshTrackedSeries,
  TvMetadataError,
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
  type MovieImportStore,
  type MovieLibraryStore,
  type MovieMetadataProvider,
  type MovieMetadataValues,
  type MovieRefreshStore,
} from '@mediarr/module-movies';
import type { Logger } from '../lib/logger.js';

/** An add-tool input: the provider id. */
export interface AddRequestInput {
  tmdbId: number;
}

export type AddSeriesOutcome =
  | { status: 'provider_not_configured' }
  | { status: 'not_found' }
  /** An unmatched library row with this title may be the item; a person has to say. */
  | { status: 'title_conflict' }
  /**
   * The item is tracked; created is false when this call found it.
   * episodesSeeded is false when the provider failed before every season
   * was in — re-adding the series seeds the rest.
   */
  | { status: 'tracked'; created: boolean; episodesSeeded: boolean; detail: TvSeriesDetailRow };

export type AddMovieOutcome =
  | { status: 'provider_not_configured' }
  | { status: 'not_found' }
  | { status: 'title_conflict' }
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
  /** The import's title lookup and set-when-null id write, for unmatched rows. */
  movieImportStore: Pick<MovieImportStore, 'findMoviesByTitle' | 'backfillMovieTmdbId'>;
  /** The refresh store whose collection lookup/creation the movie flow reuses. */
  movieRefreshStore: MovieRefreshStore;
  tvSeriesStore: Pick<TvSeriesStore, 'getSeriesDetail'>;
  movieLibraryStore: Pick<MovieLibraryStore, 'getMovie'>;
  logger: Logger;
}

/** What an add does about unmatched library rows that carry the item's title. */
type UnmatchedRow =
  | { kind: 'none' }
  /** Certainly the item: it takes the provider id. */
  | { kind: 'match'; id: string }
  /** Possibly the item: never guessed. */
  | { kind: 'uncertain' };

export function createAddRequestService(deps: AddRequestDeps): AddRequestService {
  /**
   * Series whose seeding is running or was cut short, so a re-add knows to
   * finish it. A restart forgets them; the daily refresh fills those gaps.
   */
  const unseeded = new Set<string>();

  /**
   * Seeds seasons and episodes through the sweep's one implementation, so
   * an added series carries the same episode tracking as a synced one:
   * provider rows marked, specials unmonitored, air dates in. The series is
   * tracked by now, so a provider failure answers false instead of failing
   * the add.
   */
  async function seedEpisodes(
    provider: TvMetadataProvider,
    series: { id: string; tmdbId: number },
  ): Promise<boolean> {
    unseeded.add(series.id);
    try {
      const counts = await refreshTrackedSeries(deps.tvRefreshStore, provider, series);
      if (counts === null) {
        deps.logger.warn(
          { tmdbId: series.tmdbId },
          'add_series: provider dropped the series between lookup and seeding',
        );
        return false;
      }
    } catch (error) {
      if (!(error instanceof TvMetadataError)) {
        throw error;
      }
      deps.logger.warn(
        { tmdbId: series.tmdbId, reason: error.reason },
        'add_series: provider failed while seeding episodes',
      );
      return false;
    }
    unseeded.delete(series.id);
    return true;
  }

  /**
   * The refresh sweep's own match rule (#107) decides which show an
   * unmatched row's title means, so an add never adopts a row the sweep
   * would leave for the manual identify flow.
   */
  async function findUnmatchedSeries(
    provider: TvMetadataProvider,
    tmdbId: number,
    title: string,
  ): Promise<UnmatchedRow> {
    const rows = await deps.tvAddStore.findUnmatchedByTitle(title);
    if (rows.length === 0) {
      return { kind: 'none' };
    }
    const matched = pickUnambiguousMatch(title, await provider.searchSeries(title));
    if (matched !== null && matched !== tmdbId) {
      // The title belongs to another show; this one is new.
      return { kind: 'none' };
    }
    const [row] = rows;
    return matched === tmdbId && rows.length === 1 && row !== undefined
      ? { kind: 'match', id: row.id }
      : { kind: 'uncertain' };
  }

  /**
   * Remakes share titles, so only an equal year proves the match, and only
   * two known years that differ rule it out.
   */
  async function findUnmatchedMovie(title: string, year: number | null): Promise<UnmatchedRow> {
    const rows = (await deps.movieImportStore.findMoviesByTitle(title)).filter(
      (row) =>
        row.tmdbId === null && (row.year === null || year === null || row.year === year),
    );
    const [row] = rows;
    if (row === undefined) {
      return { kind: 'none' };
    }
    return rows.length === 1 && row.year !== null && row.year === year
      ? { kind: 'match', id: row.id }
      : { kind: 'uncertain' };
  }

  return {
    async addSeries(input) {
      const { tmdbId } = input;
      const provider = deps.tvMetadataProvider;
      if (provider === null) {
        return { status: 'provider_not_configured' };
      }
      // Idempotent re-add: a tracked provider id answers the existing row
      // without an insert. The row is seeded again only when an earlier add
      // was cut short; otherwise the refresh sweep keeps it current.
      const existing = await deps.tvAddStore.findByTmdbId(tmdbId);
      if (existing !== null) {
        const episodesSeeded =
          !unseeded.has(existing.id) ||
          (await seedEpisodes(provider, { id: existing.id, tmdbId }));
        const detail = await deps.tvSeriesStore.getSeriesDetail(existing.id, new Date());
        if (detail !== null) {
          return { status: 'tracked', created: false, episodesSeeded, detail };
        }
        // The row vanished between the lookup and the detail read (a delete
        // raced this add) — fall through; the insert's conflict check keeps
        // the outcome honest.
      }
      const meta = await provider.getSeries(tmdbId);
      if (meta === null) {
        return { status: 'not_found' };
      }
      const unmatched = await findUnmatchedSeries(provider, tmdbId, meta.title);
      if (unmatched.kind === 'uncertain') {
        return { status: 'title_conflict' };
      }
      let tracked: { id: string } | null;
      let created = false;
      if (
        unmatched.kind === 'match' &&
        (await deps.tvRefreshStore.adoptSeriesTmdbId(unmatched.id, tmdbId))
      ) {
        tracked = { id: unmatched.id };
      } else {
        tracked = await deps.tvAddStore.insertTracked({ tmdbId, title: meta.title });
        created = tracked !== null;
      }
      if (tracked === null) {
        // A concurrent add won the unique index — answer the winner's row.
        const winner = await deps.tvAddStore.findByTmdbId(tmdbId);
        if (winner === null) {
          throw new Error('add_series insert conflicted with no winning row');
        }
        const detail = await deps.tvSeriesStore.getSeriesDetail(winner.id, new Date());
        if (detail === null) {
          throw new Error('add_series winning row vanished before the detail read');
        }
        // The winner's add may still be seeding, or have been cut short.
        return {
          status: 'tracked',
          created: false,
          episodesSeeded: !unseeded.has(winner.id),
          detail,
        };
      }
      const episodesSeeded = await seedEpisodes(provider, { id: tracked.id, tmdbId });
      const detail = await deps.tvSeriesStore.getSeriesDetail(tracked.id, new Date());
      if (detail === null) {
        // The row was just written — a null detail is a broken read, not a
        // user state; the same stance as the stores' "insert returned no row".
        throw new Error('add_series: detail read returned no row after insert');
      }
      return { status: 'tracked', created, episodesSeeded, detail };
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
      // Provider-derived: the refresh keeps it in step with the release date
      // until a file backs the row.
      const year = toReleaseYear(meta.releaseDate);
      const unmatched = await findUnmatchedMovie(meta.title, year);
      if (unmatched.kind === 'uncertain') {
        return { status: 'title_conflict' };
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
      if (
        unmatched.kind === 'match' &&
        (await deps.movieImportStore.backfillMovieTmdbId(unmatched.id, input.tmdbId))
      ) {
        const values: MovieMetadataValues = {};
        if (meta.overview !== null) values.overview = meta.overview;
        if (meta.posterUrl !== null) values.posterUrl = meta.posterUrl;
        if (collectionId !== null) values.collectionId = collectionId;
        if (Object.keys(values).length > 0) {
          await deps.movieRefreshStore.updateMovieMetadata(unmatched.id, values);
        }
        const detail = await deps.movieLibraryStore.getMovie(unmatched.id);
        if (detail === null) {
          throw new Error('add_movie: detail read returned no row after matching');
        }
        return { status: 'tracked', created: false, detail };
      }
      const inserted = await deps.movieAddStore.insertTracked({
        tmdbId: input.tmdbId,
        title: meta.title,
        year,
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