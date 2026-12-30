import type {
  BookAuthorRow,
  BookEditionFileLinkWrite,
  BooksImportStore,
} from '@mediarr/module-books';
import type { MovieFileLinkWrite, MovieImportStore, MovieRow } from '@mediarr/module-movies';
import type {
  MusicAlbumRow,
  MusicArtistRow,
  MusicImportStore,
  MusicTrackFileLinkWrite,
} from '@mediarr/module-music';
import type {
  TvEpisodeFileLinkWrite,
  TvImportStore,
  TvSeriesRow,
} from '@mediarr/module-tv';
import type { LibraryFileState } from '@mediarr/shared';
import type { LibraryFileFacts } from '../library-scan/store.js';
import type { PlacementLinkDeps } from './placement-link.js';

/**
 * The link step's test doubles (#639): the pipeline tests run the whole
 * import against them — no Postgres, no Redis, no real files. They answer
 * the lookups the module link functions make from a seed, record every
 * write they receive, and throw loudly on the engine's methods: the link
 * step must never reach a create, an upsert or a prune.
 */

/** What the library tracks: the seeds the doubles answer lookups with. */
export interface LinkSeed {
  movies?: Array<{ id: string; title: string; year: number | null }>;
  series?: Array<{ id: string; title: string }>;
  seasons?: Array<{ id: string; seriesId: string; seasonNumber: number }>;
  artists?: Array<{ id: string; name: string }>;
  albums?: Array<{ id: string; artistId: string; title: string; year: number | null }>;
  authors?: Array<{ id: string; name: string }>;
  books?: Array<{ id: string; authorId: string; title: string; year: number | null }>;
}

/** Faults for the best-effort link path (#639). */
export interface LinkKnobs {
  /** recordPlaced throws — the recording half goes away. */
  recordFails?: boolean;
  /** The module link write throws — the linking half goes away. */
  writeFails?: boolean;
}

export interface LinkFakeState {
  /** The library_files rows recordPlaced received, with the id it answered. */
  recorded: Array<{ id: string } & Omit<LibraryFileFacts, 'state' | 'reason'>>;
  /** The setPlacedState transitions, in order. */
  stateChanges: Array<{
    id: string;
    state: Extract<LibraryFileState, 'identified' | 'unidentified'>;
    reason: LibraryFileFacts['reason'];
  }>;
  movieLinks: MovieFileLinkWrite[];
  episodeLinks: TvEpisodeFileLinkWrite[];
  trackLinks: MusicTrackFileLinkWrite[];
  editionLinks: BookEditionFileLinkWrite[];
  albumDates: Array<{ albumId: string; addedAt: Date }>;
  scanFolderCalls: Array<{ rootFolderId: string; folder: string }>;
  /** The paths the watcher was told the import wrote (#647), in call order. */
  noteOwnWriteCalls: string[];
  /** What the watcher does with a note before it answers; a test sets it. */
  onNote?: (path: string) => Promise<void>;
  /** Every write in call order — the order the link step promises. */
  timeline: string[];
}

export interface LinkStoreDeps {
  /** The link-step deps; the harness supplies fsOps. */
  deps: Omit<PlacementLinkDeps, 'fsOps'>;
  /** What the doubles recorded, for assertions. */
  state: LinkFakeState;
}

export function createLinkStoreDeps(
  seed: LinkSeed = {},
  knobs: LinkKnobs = {},
): LinkStoreDeps {
  const state: LinkFakeState = {
    recorded: [],
    stateChanges: [],
    movieLinks: [],
    episodeLinks: [],
    trackLinks: [],
    editionLinks: [],
    albumDates: [],
    scanFolderCalls: [],
    noteOwnWriteCalls: [],
    timeline: [],
  };
  let nextFileId = 1;
  let nextSeasonId = (seed.seasons ?? []).length + 1;
  const seasons = [...(seed.seasons ?? [])];

  const unexpected = (method: string): never => {
    throw new Error(`the link step must never call ${method}`);
  };
  const wrote = (event: string): void => {
    if (knobs.writeFails === true) {
      throw new Error('database down');
    }
    state.timeline.push(event);
  };

  const movies: MovieImportStore = {
    listMovieItems: () => unexpected('listMovieItems'),
    findMovieByTmdbId: () => unexpected('findMovieByTmdbId'),
    findMoviesByTitle: async (title: string) =>
      (seed.movies ?? [])
        .filter((movie) => movie.title === title)
        .map(
          ({ id, year }): MovieRow => ({
            id,
            tmdbId: null,
            year,
            mediaItemId: null,
            libraryFileId: null,
            quality: null,
          }),
        ),
    createMovie: () => unexpected('createMovie'),
    updateMovieFile: () => unexpected('updateMovieFile'),
    linkImportedFile: async (write: MovieFileLinkWrite) => {
      wrote('link:movie');
      state.movieLinks.push(write);
      return true;
    },
    findMoviesByFoldedTitle: () => unexpected('findMoviesByFoldedTitle'),
    findMovieForFile: () => unexpected('findMovieForFile'),
    linkIdentifiedFile: () => unexpected('linkIdentifiedFile'),
    addMovieVersion: () => unexpected('addMovieVersion'),
    movieFileGone: () => unexpected('movieFileGone'),
    findVersionToPromote: () => unexpected('findVersionToPromote'),
    findMoviesToPromote: () => unexpected('findMoviesToPromote'),
    removeMovieVersion: () => unexpected('removeMovieVersion'),
    backfillMovieTmdbId: () => unexpected('backfillMovieTmdbId'),
  };

  const tv: TvImportStore = {
    listEpisodeItems: () => unexpected('listEpisodeItems'),
    listSeriesItems: () => unexpected('listSeriesItems'),
    listSeriesRows: () => unexpected('listSeriesRows'),
    findSeriesByTmdbId: () => unexpected('findSeriesByTmdbId'),
    findSeriesByTitle: async (title: string) => {
      const match = (seed.series ?? []).find((series) => series.title === title);
      return match === undefined ? null : ({ id: match.id } satisfies TvSeriesRow);
    },
    listSeriesByTitle: async (title: string) =>
      (seed.series ?? [])
        .filter((series) => series.title === title)
        .map((series): TvSeriesRow => ({ id: series.id })),
    findSeriesByFiles: () => unexpected('findSeriesByFiles'),
    createSeries: () => unexpected('createSeries'),
    repairSeriesTmdbId: () => unexpected('repairSeriesTmdbId'),
    findSeason: async (seriesId: string, seasonNumber: number) =>
      seasons.find(
        (season) => season.seriesId === seriesId && season.seasonNumber === seasonNumber,
      ) ?? null,
    createSeason: async (seriesId: string, seasonNumber: number) => {
      const created = { id: `season-${nextSeasonId++}`, seriesId, seasonNumber };
      seasons.push(created);
      return { id: created.id };
    },
    upsertEpisode: () => unexpected('upsertEpisode'),
    linkEpisodeFile: async (row: TvEpisodeFileLinkWrite) => {
      wrote('link:episode');
      state.episodeLinks.push(row);
      return true;
    },
    listEpisodeLinks: () => unexpected('listEpisodeLinks'),
    clearEpisodeFiles: () => unexpected('clearEpisodeFiles'),
    moveEpisodeFile: () => unexpected('moveEpisodeFile'),
  };

  const music: MusicImportStore = {
    listMusicAudioItems: () => unexpected('listMusicAudioItems'),
    listMusicContainerItems: () => unexpected('listMusicContainerItems'),
    linkArtistMediaItem: () => unexpected('linkArtistMediaItem'),
    linkAlbumMediaItem: () => unexpected('linkAlbumMediaItem'),
    backfillArtistMbid: () => unexpected('backfillArtistMbid'),
    backfillAlbumReleaseGroupId: () => unexpected('backfillAlbumReleaseGroupId'),
    replaceArtistMbid: () => unexpected('replaceArtistMbid'),
    findLinkedTracks: () => unexpected('findLinkedTracks'),
    linkTrackItem: () => unexpected('linkTrackItem'),
    findArtistByMbid: () => unexpected('findArtistByMbid'),
    findArtistByName: async (name: string) => {
      const match = (seed.artists ?? []).find((artist) => artist.name === name);
      return match === undefined ? null : ({ id: match.id, name: match.name } satisfies MusicArtistRow);
    },
    createArtist: () => unexpected('createArtist'),
    findAlbumByReleaseGroupId: () => unexpected('findAlbumByReleaseGroupId'),
    findAlbumsByTitle: async (artistId: string, title: string) =>
      (seed.albums ?? [])
        .filter((album) => album.artistId === artistId && album.title === title)
        .map(
          (album): MusicAlbumRow => ({
            ...album,
            releaseGroupId: null,
            mediaItemId: null,
          }),
        ),
    createAlbum: () => unexpected('createAlbum'),
    upsertTrack: () => unexpected('upsertTrack'),
    linkTrackFile: async (write: MusicTrackFileLinkWrite) => {
      wrote('link:track');
      state.trackLinks.push(write);
      return true;
    },
    setAlbumAddedDate: async (albumId: string, addedAt: Date) => {
      state.albumDates.push({ albumId, addedAt });
      return true;
    },
    deleteStaleTracksForItem: () => unexpected('deleteStaleTracksForItem'),
    deleteAlbumIfEmpty: () => unexpected('deleteAlbumIfEmpty'),
  };

  const books: BooksImportStore = {
    listBookItems: () => unexpected('listBookItems'),
    findAuthorByName: async (name: string) => {
      const match = (seed.authors ?? []).find((author) => author.name === name);
      return match === undefined ? null : ({ id: match.id, name: match.name } satisfies BookAuthorRow);
    },
    createAuthor: () => unexpected('createAuthor'),
    findBookRefsByIsbn: () => unexpected('findBookRefsByIsbn'),
    findBooksByTitle: async (authorId: string, title: string) =>
      (seed.books ?? []).filter((book) => book.authorId === authorId && book.title === title),
    createBook: () => unexpected('createBook'),
    upsertEdition: () => unexpected('upsertEdition'),
    linkEditionFile: async (write: BookEditionFileLinkWrite) => {
      wrote('link:edition');
      state.editionLinks.push(write);
      return true;
    },
    findEditionByMediaItem: () => unexpected('findEditionByMediaItem'),
    countEditionsForBook: () => unexpected('countEditionsForBook'),
    deleteBook: () => unexpected('deleteBook'),
    deleteSupersededEditionShells: () => unexpected('deleteSupersededEditionShells'),
  };

  const libraryFiles: PlacementLinkDeps['libraryFiles'] = {
    recordPlaced: async (file) => {
      if (knobs.recordFails === true) {
        throw new Error('database down');
      }
      const id = `lf-${nextFileId++}`;
      state.recorded.push({ id, ...file });
      state.timeline.push(`record:${file.path}`);
      return id;
    },
    setPlacedState: async (id, placedState, reason) => {
      state.stateChanges.push({ id, state: placedState, reason });
      state.timeline.push(`state:${id}:${placedState}`);
    },
  };

  const scanFolder = async (rootFolderId: string, folder: string): Promise<string> => {
    state.scanFolderCalls.push({ rootFolderId, folder });
    state.timeline.push(`scan:${folder}`);
    return `scan-job-${state.scanFolderCalls.length}`;
  };

  return {
    deps: {
      linkStores: { tv, movies, music, books },
      libraryFiles,
      scanFolder,
      // The watcher is told what the import wrote (#647): the events stay
      // out of it, so the placement does not start a second scan.
      noteOwnWrite: async (path: string) => {
        state.noteOwnWriteCalls.push(path);
        state.timeline.push(`note:${path}`);
        await state.onNote?.(path);
      },
    },
    state,
  };
}
