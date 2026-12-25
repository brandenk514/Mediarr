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
 * match is certain and answers title_conflict when it is not. The music and
 * books adds (#219) carry the same rule where a provider search confirms
 * identity; a book work naming no single author answers ambiguous_author.
 *
 * The music and books adds differ in two ways, both recorded on #219:
 * MusicBrainz and OpenLibrary are anonymous, so there is no
 * provider_not_configured path, and neither module has a refresh sweep to
 * backstop a cut-short seed — re-adding re-runs the seeding under its
 * provider-key dedupe instead, the self-healing variant of D1's
 * "re-add seeds the rest".
 *
 * Provider failures (TvMetadataError / MovieMetadataError /
 * MusicMetadataError / BooksMetadataError) before anything is written
 * propagate untouched — the tool layer maps them to static reason codes
 * exactly the way the search_metadata tool does. Anything else that escapes
 * reaches the tool guard (log + internal_error).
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
import {
  BooksMetadataError,
  type BooksAddStore,
  type BooksLibraryStore,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import {
  MusicMetadataError,
  type MusicAddStore,
  type MusicAlbumLibraryRow,
  type MusicArtistLibraryRow,
  type MusicImportStore,
  type MusicLibraryStore,
  type MusicMetadataProvider,
} from '@mediarr/module-music';
import type {
  BookAuthorDto,
  BookAuthorWorkRef,
  BookDto,
  BookEditionDto,
  MusicMetadataSearchHit,
  MusicMetadataReleaseRef,
} from '@mediarr/shared';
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

/** An add-artist tool input: the MusicBrainz artist MBID (#219). */
export interface AddArtistInput {
  artistMbid: string;
}

/** An add-author tool input: the OpenLibrary author key (#219). */
export interface AddAuthorInput {
  authorKey: string;
}

/** An add-book tool input: the OpenLibrary work key (#219). */
export interface AddBookInput {
  workKey: string;
}

/** The artist detail the add answers: the library store's own read shape. */
export type MusicArtistDetail = {
  artist: MusicArtistLibraryRow;
  albums: MusicAlbumLibraryRow[];
};

/** The author/book details the adds answer: the books store's DTO-shaped reads. */
export type BookAuthorDetail = { author: BookAuthorDto; books: BookDto[] };
export type BookBookDetail = { book: BookDto; editions: BookEditionDto[] };

/**
 * The music and books add outcomes (#219): no provider_not_configured —
 * MusicBrainz and OpenLibrary are anonymous and their providers are never
 * null — and add_author carries no title_conflict, because OpenLibrary
 * search answers author names, not keys, so nothing confirms identity and
 * a duplicated author row cannot cause a double download (books are the
 * searched unit, workKey-unique).
 */
export type AddArtistOutcome =
  | { status: 'not_found' }
  | { status: 'title_conflict' }
  | { status: 'tracked'; created: boolean; detail: MusicArtistDetail };

export type AddAuthorOutcome =
  | { status: 'not_found' }
  | { status: 'tracked'; created: boolean; detail: BookAuthorDetail };

export type AddBookOutcome =
  | { status: 'not_found' }
  /** The work names no single author — never guessed (#219). */
  | { status: 'ambiguous_author' }
  | { status: 'title_conflict' }
  | { status: 'tracked'; created: boolean; detail: BookBookDetail };

export interface AddRequestService {
  addSeries(input: AddRequestInput): Promise<AddSeriesOutcome>;
  addMovie(input: AddRequestInput): Promise<AddMovieOutcome>;
  addArtist(input: AddArtistInput): Promise<AddArtistOutcome>;
  addAuthor(input: AddAuthorInput): Promise<AddAuthorOutcome>;
  addBook(input: AddBookInput): Promise<AddBookOutcome>;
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
  /** MusicBrainz and OpenLibrary are anonymous: these are never null (#219). */
  musicMetadataProvider: MusicMetadataProvider;
  booksMetadataProvider: BooksMetadataProvider;
  musicAddStore: MusicAddStore;
  /** The import's set-when-null MBID write, for matched unmatched artists. */
  musicImportStore: Pick<MusicImportStore, 'backfillArtistMbid'>;
  booksAddStore: BooksAddStore;
  musicLibraryStore: Pick<MusicLibraryStore, 'getArtistWithAlbums'>;
  booksLibraryStore: Pick<BooksLibraryStore, 'getAuthorWithBooks' | 'getBookWithEditions'>;
  logger: Logger;
}

/** What an add does about unmatched library rows that carry the item's title. */
type UnmatchedRow =
  | { kind: 'none' }
  /** Certainly the item: it takes the provider id. */
  | { kind: 'match'; id: string }
  /** Possibly the item: never guessed. */
  | { kind: 'uncertain' };

/**
 * The music-side mirror of the sweep's unambiguous-match rule (#107): a
 * single search hit is the match, and so is exactly one case-insensitive
 * exact-name hit among several results. MusicBrainz's artist search is the
 * identity-confirming surface the add flow has, so an adoption waits on it
 * the same way add_series does.
 */
function pickUnambiguousArtistMatch(
  name: string,
  hits: MusicMetadataSearchHit[],
): string | null {
  if (hits.length === 0) {
    return null;
  }
  const normalized = name.trim().toLowerCase();
  const exacts = hits.filter((hit) => hit.name.trim().toLowerCase() === normalized);
  if (exacts.length === 1) {
    return exacts[0]?.artistMbid ?? null;
  }
  if (hits.length === 1) {
    return hits[0]?.artistMbid ?? null;
  }
  return null;
}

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

  /**
   * The artist-side mirror of findUnmatchedSeries: MusicBrainz's search
   * decides whether an unmatched row's name means this artist, so an add
   * never adopts a row the manual identify flow should own.
   */
  async function findUnmatchedArtist(
    provider: MusicMetadataProvider,
    artistMbid: string,
    name: string,
  ): Promise<UnmatchedRow> {
    const rows = await deps.musicAddStore.findUnmatchedByName(name);
    if (rows.length === 0) {
      return { kind: 'none' };
    }
    const matched = pickUnambiguousArtistMatch(name, await provider.searchArtists(name));
    if (matched !== null && matched !== artistMbid) {
      // The name belongs to another artist; this one is new.
      return { kind: 'none' };
    }
    const [row] = rows;
    return matched === artistMbid && rows.length === 1 && row !== undefined
      ? { kind: 'match', id: row.id }
      : { kind: 'uncertain' };
  }

  /**
   * Seeds an artist's release groups as file-less monitored albums — the
   * wanted-album sweep's (#161) missing definition, so they enter
   * auto-search immediately. The release-group dedupe makes a re-add's
   * seeding a no-op for albums already in, which is what lets re-adds heal
   * a cut-short seed: neither module has a refresh sweep to do it.
   */
  async function seedArtistAlbums(
    artistId: string,
    releases: MusicMetadataReleaseRef[],
  ): Promise<void> {
    const seeded = new Set(await deps.musicAddStore.listSeededReleaseGroupIds(artistId));
    for (const release of releases) {
      if (seeded.has(release.releaseGroupId)) {
        continue;
      }
      await deps.musicAddStore.insertSeededAlbum({
        artistId,
        title: release.title,
        releaseGroupId: release.releaseGroupId,
      });
      // Guards against a duplicate ref inside one provider response.
      seeded.add(release.releaseGroupId);
    }
  }

  /**
   * Seeds an author's first page of works as file-less monitored books —
   * the wanted-book sweep's (#176) missing definition. createBookTracked's
   * unique workKey and on-conflict no-op ARE the dedupe, so re-adding an
   * author never duplicates a work. Editions are not seeded: attribution
   * is the import engine's ISBN job (#175).
   */
  async function seedAuthorBooks(authorId: string, works: BookAuthorWorkRef[]): Promise<void> {
    for (const work of works) {
      await deps.booksAddStore.createBookTracked({
        authorId,
        title: work.title,
        workKey: work.workKey,
        year: null,
      });
    }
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

    async addArtist(input) {
      const provider = deps.musicMetadataProvider;
      // Idempotent re-add: the tracked artist answers created: false — and
      // the seeding re-runs under its dedupe, the self-healing that stands
      // in for a refresh sweep neither module has (#219). A provider
      // failure here is best-effort: the row is tracked already.
      const existing = await deps.musicAddStore.findByMbid(input.artistMbid);
      if (existing !== null) {
        try {
          const meta = await provider.getArtist(input.artistMbid);
          if (meta === null) {
            deps.logger.warn(
              { artistMbid: input.artistMbid },
              'add_artist: provider dropped the artist between lookup and re-seeding',
            );
          } else {
            await seedArtistAlbums(existing.id, meta.releases);
          }
        } catch (error) {
          if (!(error instanceof MusicMetadataError)) {
            throw error;
          }
          deps.logger.warn(
            { artistMbid: input.artistMbid, reason: error.reason },
            'add_artist: provider failed while re-seeding albums',
          );
        }
        const detail = await deps.musicLibraryStore.getArtistWithAlbums(existing.id);
        if (detail !== null) {
          return { status: 'tracked', created: false, detail };
        }
        // The row vanished between the lookup and the detail read (a delete
        // raced this add) — fall through; the insert's conflict check keeps
        // the outcome honest.
      }
      const meta = await provider.getArtist(input.artistMbid);
      if (meta === null) {
        return { status: 'not_found' };
      }
      const unmatched = await findUnmatchedArtist(provider, input.artistMbid, meta.name);
      if (unmatched.kind === 'uncertain') {
        return { status: 'title_conflict' };
      }
      let trackedId: string;
      let created = false;
      if (
        unmatched.kind === 'match' &&
        (await deps.musicImportStore.backfillArtistMbid(unmatched.id, input.artistMbid))
      ) {
        trackedId = unmatched.id;
      } else {
        const inserted = await deps.musicAddStore.insertTracked({
          artistMbid: input.artistMbid,
          name: meta.name,
          sortName: meta.sortName,
        });
        if (inserted === null) {
          // A concurrent add won the unique index — answer the winner's row;
          // the winner's own add seeds the albums.
          const winner = await deps.musicAddStore.findByMbid(input.artistMbid);
          if (winner === null) {
            throw new Error('add_artist insert conflicted with no winning row');
          }
          const detail = await deps.musicLibraryStore.getArtistWithAlbums(winner.id);
          if (detail === null) {
            throw new Error('add_artist winning row vanished before the detail read');
          }
          return { status: 'tracked', created: false, detail };
        }
        trackedId = inserted.id;
        created = true;
      }
      await seedArtistAlbums(trackedId, meta.releases);
      const detail = await deps.musicLibraryStore.getArtistWithAlbums(trackedId);
      if (detail === null) {
        // The row was just written — a null detail is a broken read, not a
        // user state; the same stance as add_series.
        throw new Error('add_artist: detail read returned no row after insert');
      }
      return { status: 'tracked', created, detail };
    },

    async addAuthor(input) {
      const provider = deps.booksMetadataProvider;
      // Idempotent re-add with self-healing re-seeding, as add_artist.
      const existing = await deps.booksAddStore.findAuthorByKey(input.authorKey);
      if (existing !== null) {
        try {
          const meta = await provider.getAuthor(input.authorKey);
          if (meta === null) {
            deps.logger.warn(
              { authorKey: input.authorKey },
              'add_author: provider dropped the author between lookup and re-seeding',
            );
          } else {
            await seedAuthorBooks(existing.id, meta.works);
          }
        } catch (error) {
          if (!(error instanceof BooksMetadataError)) {
            throw error;
          }
          deps.logger.warn(
            { authorKey: input.authorKey, reason: error.reason },
            'add_author: provider failed while re-seeding books',
          );
        }
        const detail = await deps.booksLibraryStore.getAuthorWithBooks(existing.id);
        if (detail !== null) {
          return { status: 'tracked', created: false, detail };
        }
        // Same vanishing-row fall-through as add_series.
      }
      const meta = await provider.getAuthor(input.authorKey);
      if (meta === null) {
        return { status: 'not_found' };
      }
      const inserted = await deps.booksAddStore.createAuthorTracked({
        authorKey: input.authorKey,
        name: meta.name,
      });
      if (inserted === null) {
        // A concurrent add won the unique index — answer the winner's row.
        const winner = await deps.booksAddStore.findAuthorByKey(input.authorKey);
        if (winner === null) {
          throw new Error('add_author insert conflicted with no winning row');
        }
        const detail = await deps.booksLibraryStore.getAuthorWithBooks(winner.id);
        if (detail === null) {
          throw new Error('add_author winning row vanished before the detail read');
        }
        return { status: 'tracked', created: false, detail };
      }
      await seedAuthorBooks(inserted.id, meta.works);
      const detail = await deps.booksLibraryStore.getAuthorWithBooks(inserted.id);
      if (detail === null) {
        throw new Error('add_author: detail read returned no row after insert');
      }
      return { status: 'tracked', created: true, detail };
    },

    async addBook(input) {
      const provider = deps.booksMetadataProvider;
      // Idempotent re-add: no seeding — a book's editions are the import
      // engine's ISBN attribution (#175), never the add's guess.
      const existing = await deps.booksAddStore.findBookByWorkKey(input.workKey);
      if (existing !== null) {
        const detail = await deps.booksLibraryStore.getBookWithEditions(existing.id);
        if (detail !== null) {
          return { status: 'tracked', created: false, detail };
        }
        // Same vanishing-row fall-through as add_series.
      }
      const meta = await provider.getWork(input.workKey);
      if (meta === null) {
        return { status: 'not_found' };
      }
      // The single-author rule (#219): a work naming no one or several
      // people answers ambiguous_author — the add never picks a favorite.
      const [author] = meta.authors;
      if (author === undefined || meta.authors.length !== 1) {
        return { status: 'ambiguous_author' };
      }
      // Find-or-create the author row — the movie flow's collection
      // pattern: one getAuthor call, only when creating. A work whose
      // author OpenLibrary no longer resolves has nothing to track under.
      const foundAuthor = await deps.booksAddStore.findAuthorByKey(author.authorKey);
      let authorId: string;
      if (foundAuthor !== null) {
        authorId = foundAuthor.id;
      } else {
        const authorMeta = await provider.getAuthor(author.authorKey);
        if (authorMeta === null) {
          deps.logger.warn(
            { workKey: input.workKey, authorKey: author.authorKey },
            'add_book: work references an author OpenLibrary does not resolve',
          );
          return { status: 'not_found' };
        }
        const createdAuthor = await deps.booksAddStore.createAuthorTracked({
          authorKey: author.authorKey,
          name: authorMeta.name,
        });
        if (createdAuthor === null) {
          // A concurrent add won the unique index — use the winner's row.
          const winner = await deps.booksAddStore.findAuthorByKey(author.authorKey);
          if (winner === null) {
            throw new Error('add_book author insert conflicted with no winning row');
          }
          authorId = winner.id;
        } else {
          authorId = createdAuthor.id;
        }
      }
      // The movie flow's proof rule (#218): remakes and reissues share
      // titles, so only an equal year proves the match, and only two known
      // years that differ rule it out.
      const rows = (
        await deps.booksAddStore.findUnmatchedBooksByTitle(authorId, meta.title)
      ).filter(
        (row) =>
          row.year === null ||
          meta.firstPublishYear === null ||
          row.year === meta.firstPublishYear,
      );
      const [row] = rows;
      if (row !== undefined) {
        const certain =
          rows.length === 1 && row.year !== null && row.year === meta.firstPublishYear;
        if (!certain) {
          return { status: 'title_conflict' };
        }
        if (await deps.booksAddStore.backfillBookWorkKey(row.id, input.workKey)) {
          const detail = await deps.booksLibraryStore.getBookWithEditions(row.id);
          if (detail === null) {
            throw new Error('add_book: detail read returned no row after matching');
          }
          return { status: 'tracked', created: false, detail };
        }
        // The backfill lost a race — another add matched the row first;
        // the insert below answers that row through the unique workKey.
      }
      const inserted = await deps.booksAddStore.createBookTracked({
        authorId,
        title: meta.title,
        workKey: input.workKey,
        year: meta.firstPublishYear,
      });
      if (inserted === null) {
        // A concurrent add won the unique index — answer the winner's row.
        const winner = await deps.booksAddStore.findBookByWorkKey(input.workKey);
        if (winner === null) {
          throw new Error('add_book insert conflicted with no winning row');
        }
        const detail = await deps.booksLibraryStore.getBookWithEditions(winner.id);
        if (detail === null) {
          throw new Error('add_book winning row vanished before the detail read');
        }
        return { status: 'tracked', created: false, detail };
      }
      const detail = await deps.booksLibraryStore.getBookWithEditions(inserted.id);
      if (detail === null) {
        throw new Error('add_book: detail read returned no row after insert');
      }
      return { status: 'tracked', created: true, detail };
    },
  };
}