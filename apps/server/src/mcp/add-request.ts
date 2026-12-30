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
 * backstop a cut-short seed — re-adding an artist or author always compares
 * the provider's list with the library and adds what is missing. That is
 * also how an artist the import created gets the rest of its discography.
 *
 * The library import and the wanted sweeps know music and books by name
 * only. A second row with the same artist and title, or author and title,
 * would never receive its files and would be downloaded again and again, so
 * the seeding and the adds never create one.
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
  reportedReleaseDates,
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
  planAlbumSeeds,
  type MusicAddStore,
  type MusicAlbumStatsRow,
  type MusicArtistLibraryRow,
  type MusicImportStore,
  type MusicLibraryStore,
  type MusicMetadataProvider,
} from '@mediarr/module-music';
import {
  parsePreciseDate,
  titleKey,
  type BookAuthorDto,
  type BookAuthorMetadata,
  type BookAuthorWorkRef,
  type BookBookDetailDto,
  type BookLibraryBookDto,
  type MusicMetadataSearchHit,
} from '@mediarr/shared';
import { createKeyedQueue } from '../lib/keyed-queue.js';
import type { Logger } from '../lib/logger.js';
import type { MovieSettingsStore } from '../movie-settings/store.js';

/** An add-tool input: the provider id. */
export interface AddRequestInput {
  tmdbId: number;
  /**
   * The id for the library row, if this call creates it. Who stores it first
   * can tell later which title it added, also when the add was cut short (#343).
   */
  newId?: string;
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

/**
 * A set-artist-mbid tool input (#642): the tracked artist's library id and
 * the MusicBrainz id to give it — the id add_artist's title_conflict asks
 * for.
 */
export interface SetArtistMbidInput {
  artistId: string;
  artistMbid: string;
  /** Whether an id the artist already has is corrected (#714 review). */
  replace?: boolean | undefined;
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
  albums: MusicAlbumStatsRow[];
};

/** The author/book details the adds answer: the books store's DTO-shaped reads. */
export type BookAuthorDetail = { author: BookAuthorDto; books: BookLibraryBookDto[] };
export type BookBookDetail = BookBookDetailDto;

/**
 * The music and books add outcomes (#219): no provider_not_configured —
 * MusicBrainz and OpenLibrary are anonymous and their providers are never
 * null.
 */
export type AddArtistOutcome =
  | { status: 'not_found' }
  | { status: 'title_conflict' }
  | {
      status: 'tracked';
      created: boolean;
      /** False when the provider failed first — only a re-add fetches the rest. */
      albumsSeeded: boolean;
      albumsAdded: number;
      detail: MusicArtistDetail;
    };

/**
 * The set-artist-mbid outcome (#642): `set` wrote the id, `already_set`
 * answers an artist identified already — with the id it carries, which is
 * the same one or, unless the call asks to replace it, another one.
 * `not_found` is the artist gone, `unknown_mbid` an id MusicBrainz has no
 * artist for; `conflict` is another artist holding the id the unique index
 * guards.
 */
export type SetArtistMbidOutcome =
  | { status: 'set'; musicbrainzMbid: string }
  | { status: 'already_set'; musicbrainzMbid: string }
  | { status: 'not_found'; musicbrainzMbid: string }
  | { status: 'unknown_mbid'; musicbrainzMbid: string }
  | { status: 'conflict'; musicbrainzMbid: string };

export type AddAuthorOutcome =
  | { status: 'not_found' }
  | { status: 'title_conflict' }
  | {
      status: 'tracked';
      created: boolean;
      /** False when the provider failed first — only a re-add fetches the books. */
      booksSeeded: boolean;
      booksAdded: number;
      detail: BookAuthorDetail;
    };

export type AddBookOutcome =
  | { status: 'not_found' }
  /** The work names no single author — never guessed (#219). */
  | { status: 'ambiguous_author' }
  | { status: 'title_conflict' }
  | {
      status: 'tracked';
      created: boolean;
      /** Auto-search skips every book of an author who is not monitored. */
      authorMonitored: boolean;
      detail: BookBookDetail;
    };

export interface AddRequestService {
  addSeries(input: AddRequestInput): Promise<AddSeriesOutcome>;
  addMovie(input: AddRequestInput): Promise<AddMovieOutcome>;
  addArtist(input: AddArtistInput): Promise<AddArtistOutcome>;
  /** Gives a tracked artist its MusicBrainz id, or corrects it when asked to (#642). */
  setArtistMbid(input: SetArtistMbidInput): Promise<SetArtistMbidOutcome>;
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
  /**
   * The movie-module settings (#519): the release-date country the add
   * flow asks getMovie for, so an added movie carries its dates from the
   * start instead of counting as unreleased until the next daily refresh.
   */
  movieSettings: Pick<MovieSettingsStore, 'getSettings'>;
  tvSeriesStore: Pick<TvSeriesStore, 'getSeriesDetail'>;
  movieLibraryStore: Pick<MovieLibraryStore, 'getMovie'>;
  /** MusicBrainz and OpenLibrary are anonymous: these are never null (#219). */
  musicMetadataProvider: MusicMetadataProvider;
  booksMetadataProvider: BooksMetadataProvider;
  musicAddStore: MusicAddStore;
  /** The import's set-when-null MBID writes, for matched rows without one. */
  musicImportStore: Pick<
    MusicImportStore,
    'backfillArtistMbid' | 'replaceArtistMbid' | 'backfillAlbumReleaseGroupId'
  >;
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

/**
 * A title reduced to what two sources agree on: no subtitle, series note or
 * punctuation. Only good enough as evidence next to a matching author name.
 */
function looseTitle(title: string): string {
  return (title.split(/[:(]/)[0] ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function createAddRequestService(deps: AddRequestDeps): AddRequestService {
  /**
   * Runs one seeding per artist or author at a time. A seeding reads what is
   * there and then inserts what is not; two at once (an agent that retries)
   * would both insert the same albums.
   */
  const oneAtATime = createKeyedQueue();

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
   * auto-search immediately. Albums the library already holds are left
   * alone, or take their release-group id when the match is certain. The
   * artist is tracked by now, so a provider failure answers false instead
   * of failing the add.
   */
  async function seedArtistAlbums(
    artistId: string,
    artistMbid: string,
  ): Promise<{ albumsSeeded: boolean; albumsAdded: number }> {
    return oneAtATime(artistId, async () => {
      let groups;
      try {
        groups = await deps.musicMetadataProvider.listReleaseGroups(artistMbid);
      } catch (error) {
        if (!(error instanceof MusicMetadataError)) {
          throw error;
        }
        deps.logger.warn(
          { artistMbid, reason: error.reason },
          'add_artist: provider failed while seeding albums',
        );
        return { albumsSeeded: false, albumsAdded: 0 };
      }
      const plan = planAlbumSeeds(await deps.musicAddStore.listAlbums(artistId), groups);
      for (const match of plan.matches) {
        await deps.musicImportStore.backfillAlbumReleaseGroupId(
          match.albumId,
          match.releaseGroupId,
        );
      }
      for (const group of plan.inserts) {
        // The group's first-release date, parsed for the calendar's columns
        // (#596 review): a new title gets its date the moment it is added,
        // without waiting for the next metadata refresh.
        const precise = parsePreciseDate(group.firstReleaseDate);
        await deps.musicAddStore.insertSeededAlbum({
          artistId,
          title: group.title,
          releaseGroupId: group.releaseGroupId,
          firstReleaseDate: precise?.date ?? null,
          firstReleasePrecision: precise?.precision ?? null,
        });
      }
      return { albumsSeeded: true, albumsAdded: plan.inserts.length };
    });
  }

  /** Seeds a tracked artist and answers it; null when the row is gone. */
  async function trackedArtist(
    artistId: string,
    artistMbid: string,
    created: boolean,
  ): Promise<AddArtistOutcome | null> {
    const seeding = await seedArtistAlbums(artistId, artistMbid);
    const detail = await deps.musicLibraryStore.getArtistWithAlbums(artistId);
    return detail === null ? null : { status: 'tracked', created, ...seeding, detail };
  }

  /**
   * Seeds an author's first page of works as file-less monitored books —
   * the wanted-book sweep's (#176) missing definition. A title the author
   * already has is left out: the work refs carry no year, so nothing proves
   * whether it is the same book. Editions are not seeded: attribution is the
   * import engine's ISBN job (#175). Answers how many books went in.
   */
  async function seedAuthorBooks(authorId: string, works: BookAuthorWorkRef[]): Promise<number> {
    return oneAtATime(authorId, async () => {
      const titles = new Set(
        (await deps.booksAddStore.listBooks(authorId)).map((book) => titleKey(book.title)),
      );
      // A title with nothing a path can hold could never receive its file.
      titles.add('');
      let added = 0;
      for (const work of works) {
        const key = titleKey(work.title);
        if (titles.has(key)) {
          continue;
        }
        titles.add(key);
        const inserted = await deps.booksAddStore.createBookTracked({
          authorId,
          title: work.title,
          workKey: work.workKey,
          year: null,
        });
        if (inserted !== null) {
          added += 1;
        }
      }
      return added;
    });
  }

  /**
   * The author row for a key no row holds yet: a certain match among the
   * import's key-less authors, or else a new row. The import writes no
   * keys, and its author with this name may own the very books an add would
   * queue. OpenLibrary can't confirm a name, but the books can: an author
   * with one of these titles is this one, and an author without any books
   * has nothing to mix up. Null when the name may be somebody else's.
   */
  async function resolveNewAuthor(
    meta: BookAuthorMetadata,
    authorKey: string,
    requestedTitle?: string,
  ): Promise<{ id: string; created: boolean } | null> {
    const rows = await deps.booksAddStore.findUnmatchedAuthorsByName(meta.name);
    const [row] = rows;
    if (row !== undefined) {
      const known = new Set(meta.works.map((work) => looseTitle(work.title)));
      if (requestedTitle !== undefined) {
        known.add(looseTitle(requestedTitle));
      }
      known.delete('');
      const books = await deps.booksAddStore.listBooks(row.id);
      const certain =
        rows.length === 1 &&
        (books.length === 0 || books.some((book) => known.has(looseTitle(book.title))));
      if (!certain) {
        return null;
      }
      if (await deps.booksAddStore.backfillAuthorKey(row.id, authorKey)) {
        return { id: row.id, created: false };
      }
      // A concurrent add took the key or the row; the insert below decides.
    }
    const inserted = await deps.booksAddStore.createAuthorTracked({ authorKey, name: meta.name });
    if (inserted !== null) {
      return { id: inserted.id, created: true };
    }
    // A concurrent add won the unique index — use the winner's row.
    const winner = await deps.booksAddStore.findAuthorByKey(authorKey);
    if (winner === null) {
      throw new Error('author insert conflicted with no winning row');
    }
    return { id: winner.id, created: false };
  }

  /** Answers a tracked book; null when the row is gone. */
  async function trackedBook(bookId: string, created: boolean): Promise<AddBookOutcome | null> {
    const detail = await deps.booksLibraryStore.getBookWithEditions(bookId);
    if (detail === null) {
      return null;
    }
    const authorMonitored = await deps.booksAddStore.isAuthorMonitored(detail.book.authorId);
    return { status: 'tracked', created, authorMonitored, detail };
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
        tracked = await deps.tvAddStore.insertTracked({ id: input.newId, tmdbId, title: meta.title });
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
      // The configured country's release dates ride the same lookup (#519):
      // an added movie counts as released from its dates, not from the next
      // daily refresh — which is up to 24 hours away.
      const { releaseDateCountry } = await deps.movieSettings.getSettings();
      const meta = await provider.getMovie(input.tmdbId, { releaseDateCountry });
      if (meta === null) {
        return { status: 'not_found' };
      }
      // Provider-derived: the refresh keeps it in step with the release date
      // until a file backs the row.
      const year = toReleaseYear(meta.releaseDate);
      const releaseDates = reportedReleaseDates(meta);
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
        if (meta.backdropPath !== null) values.backdropPath = meta.backdropPath;
        if (collectionId !== null) values.collectionId = collectionId;
        // The release dates ride along (#519): the adopted row counts as
        // released from its dates, exactly like a freshly inserted one.
        if (releaseDates !== null) Object.assign(values, releaseDates);
        if (Object.keys(values).length > 0) {
          await deps.movieRefreshStore.updateMovieMetadata(unmatched.id, input.tmdbId, values);
        }
        const detail = await deps.movieLibraryStore.getMovie(unmatched.id);
        if (detail === null) {
          throw new Error('add_movie: detail read returned no row after matching');
        }
        return { status: 'tracked', created: false, detail };
      }
      const inserted = await deps.movieAddStore.insertTracked({
        id: input.newId,
        tmdbId: input.tmdbId,
        title: meta.title,
        year,
        overview: meta.overview,
        posterUrl: meta.posterUrl,
        backdropPath: meta.backdropPath,
        collectionId,
        theatricalReleaseDate: releaseDates?.theatricalReleaseDate ?? null,
        digitalReleaseDate: releaseDates?.digitalReleaseDate ?? null,
        physicalReleaseDate: releaseDates?.physicalReleaseDate ?? null,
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
      // MBIDs are stored lowercase; the column compares them as text.
      const requested = input.artistMbid.toLowerCase();
      const existing = await deps.musicAddStore.findByMbid(requested);
      if (existing !== null) {
        const answer = await trackedArtist(existing.id, requested, false);
        if (answer !== null) {
          return answer;
        }
        // The row vanished between the lookup and the detail read (a delete
        // raced this add) — fall through; the insert's conflict check keeps
        // the outcome honest.
      }
      const meta = await provider.getArtist(requested);
      if (meta === null) {
        return { status: 'not_found' };
      }
      // MusicBrainz answers a merged artist's old id with the current one.
      const artistMbid = meta.artistMbid.toLowerCase();
      if (artistMbid !== requested) {
        const merged = await deps.musicAddStore.findByMbid(artistMbid);
        const answer = merged && (await trackedArtist(merged.id, artistMbid, false));
        if (answer !== null) {
          return answer;
        }
      }
      const unmatched = await findUnmatchedArtist(provider, artistMbid, meta.name);
      if (unmatched.kind === 'uncertain') {
        return { status: 'title_conflict' };
      }
      let artistId: string;
      let created = false;
      if (
        unmatched.kind === 'match' &&
        (await deps.musicImportStore.backfillArtistMbid(unmatched.id, artistMbid))
      ) {
        artistId = unmatched.id;
      } else {
        const inserted = await deps.musicAddStore.insertTracked({
          artistMbid,
          name: meta.name,
          sortName: meta.sortName,
        });
        created = inserted !== null;
        // A concurrent add won the unique index — answer the winner's row.
        const row = inserted ?? (await deps.musicAddStore.findByMbid(artistMbid));
        if (row === null) {
          throw new Error('add_artist insert conflicted with no winning row');
        }
        artistId = row.id;
      }
      const answer = await trackedArtist(artistId, artistMbid, created);
      if (answer === null) {
        // The row was just written — a null detail is a broken read, not a
        // user state; the same stance as add_series.
        throw new Error('add_artist: detail read returned no row after insert');
      }
      return answer;
    },

    async setArtistMbid(input) {
      // MBIDs are stored lowercase; the column compares them as text.
      const requested = input.artistMbid.toLowerCase();
      const before = await deps.musicLibraryStore.getArtistWithAlbums(input.artistId);
      if (before === null) {
        return { status: 'not_found', musicbrainzMbid: requested };
      }
      const current = before.artist.artistMbid;
      if (current !== null && (current === requested || input.replace !== true)) {
        return { status: 'already_set', musicbrainzMbid: current };
      }
      // Asked first (#714 review): an id of something else — an album, or one
      // nobody ever had — would look like an identified artist from then on.
      const meta = await deps.musicMetadataProvider.getArtist(requested);
      if (meta === null) {
        return { status: 'unknown_mbid', musicbrainzMbid: requested };
      }
      // MusicBrainz answers a merged artist's old id with the current one.
      const artistMbid = meta.artistMbid.toLowerCase();
      const isWritten =
        input.replace === true
          ? await deps.musicImportStore.replaceArtistMbid(input.artistId, artistMbid)
          : await deps.musicImportStore.backfillArtistMbid(input.artistId, artistMbid);
      if (isWritten) {
        return { status: 'set', musicbrainzMbid: artistMbid };
      }
      // The write refuses for three reasons; the row says which it was.
      const after = await deps.musicLibraryStore.getArtistWithAlbums(input.artistId);
      if (after === null) {
        return { status: 'not_found', musicbrainzMbid: artistMbid };
      }
      if (after.artist.artistMbid !== null && input.replace !== true) {
        return { status: 'already_set', musicbrainzMbid: after.artist.artistMbid };
      }
      return { status: 'conflict', musicbrainzMbid: artistMbid };
    },

    async addAuthor(input) {
      const provider = deps.booksMetadataProvider;
      const existing = await deps.booksAddStore.findAuthorByKey(input.authorKey);
      if (existing !== null) {
        // The author is tracked already, so a provider failure only means
        // that the seeding has to wait.
        let booksSeeded = false;
        let booksAdded = 0;
        try {
          const meta = await provider.getAuthor(input.authorKey);
          if (meta !== null) {
            booksAdded = await seedAuthorBooks(existing.id, meta.works);
            booksSeeded = true;
          }
        } catch (error) {
          if (!(error instanceof BooksMetadataError)) {
            throw error;
          }
          deps.logger.warn(
            { authorKey: input.authorKey, reason: error.reason },
            'add_author: provider failed while seeding books',
          );
        }
        const detail = await deps.booksLibraryStore.getAuthorWithBooks(existing.id);
        if (detail !== null) {
          return { status: 'tracked', created: false, booksSeeded, booksAdded, detail };
        }
        // Same vanishing-row fall-through as add_series.
      }
      const meta = await provider.getAuthor(input.authorKey);
      if (meta === null) {
        return { status: 'not_found' };
      }
      const author = await resolveNewAuthor(meta, input.authorKey);
      if (author === null) {
        return { status: 'title_conflict' };
      }
      const booksAdded = await seedAuthorBooks(author.id, meta.works);
      const detail = await deps.booksLibraryStore.getAuthorWithBooks(author.id);
      if (detail === null) {
        throw new Error('add_author: detail read returned no row after insert');
      }
      return { status: 'tracked', created: author.created, booksSeeded: true, booksAdded, detail };
    },

    async addBook(input) {
      const provider = deps.booksMetadataProvider;
      // Idempotent re-add: no seeding — a book's editions are the import
      // engine's ISBN attribution (#175), never the add's guess.
      const existing = await deps.booksAddStore.findBookByWorkKey(input.workKey);
      if (existing !== null) {
        const answer = await trackedBook(existing.id, false);
        if (answer !== null) {
          return answer;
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
      // pattern: one getAuthor call, only when no row holds the key. A work
      // whose author OpenLibrary no longer resolves has nothing to track
      // under.
      let trackedAuthor = await deps.booksAddStore.findAuthorByKey(author.authorKey);
      if (trackedAuthor === null) {
        const authorMeta = await provider.getAuthor(author.authorKey);
        if (authorMeta === null) {
          deps.logger.warn(
            { workKey: input.workKey, authorKey: author.authorKey },
            'add_book: work references an author OpenLibrary does not resolve',
          );
          return { status: 'not_found' };
        }
        trackedAuthor = await resolveNewAuthor(authorMeta, author.authorKey, meta.title);
        if (trackedAuthor === null) {
          return { status: 'title_conflict' };
        }
      }
      const authorId = trackedAuthor.id;
      // The movie flow's proof rule (#218): remakes and reissues share
      // titles, so only an equal year proves the match, and only two known
      // years that differ rule it out. A book with another work key counts
      // too: OpenLibrary often lists one book as several works.
      const rivals = (await deps.booksAddStore.listBooks(authorId)).filter(
        (book) =>
          titleKey(book.title) === titleKey(meta.title) &&
          (book.year === null ||
            meta.firstPublishYear === null ||
            book.year === meta.firstPublishYear),
      );
      const [rival] = rivals;
      if (rival !== undefined && rival.workKey !== input.workKey) {
        const certain =
          rivals.length === 1 &&
          rival.workKey === null &&
          rival.year !== null &&
          rival.year === meta.firstPublishYear;
        if (!certain) {
          return { status: 'title_conflict' };
        }
        if (await deps.booksAddStore.backfillBookWorkKey(rival.id, input.workKey)) {
          const answer = await trackedBook(rival.id, false);
          if (answer === null) {
            throw new Error('add_book: detail read returned no row after matching');
          }
          return answer;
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
      // A concurrent add won the unique index — answer the winner's row.
      const row = inserted ?? (await deps.booksAddStore.findBookByWorkKey(input.workKey));
      if (row === null) {
        throw new Error('add_book insert conflicted with no winning row');
      }
      const answer = await trackedBook(row.id, inserted !== null);
      if (answer === null) {
        throw new Error('add_book: detail read returned no row after insert');
      }
      return answer;
    },
  };
}
