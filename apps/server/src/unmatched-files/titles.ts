import type { Work, WorkCatalogs } from '@mediarr/module-discover';
import { toReleaseYear, type MovieMetadataProvider } from '@mediarr/module-movies';
import { numberedEpisodesOf, type TvIdentifyProvider } from '@mediarr/module-tv';
import type {
  LibraryFileCandidate,
  RootFolderModule,
  TitleChoice,
  TitleChoicesDto,
  TvMetadataSeries,
} from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import { fromProvider } from '../titles/lookup.js';
import type { FileToMatch, LibraryTitle, UnmatchedFileStore } from './store.js';

export interface TitleFinderDeps {
  store: Pick<UnmatchedFileStore, 'toMatch' | 'titles' | 'episodes'>;
  /** Null without a TMDB key. */
  movies: Pick<MovieMetadataProvider, 'searchMovies' | 'getMovie' | 'findByImdbId'> | null;
  tv: Pick<TvIdentifyProvider, 'searchSeries' | 'getSeries' | 'findSeriesByExternalId'> | null;
  works: WorkCatalogs;
}

export interface TitleFinder {
  /** What identification thought the files could be, best first. */
  guesses(module: RootFolderModule, fileIds: readonly string[]): Promise<TitleChoicesDto>;
  /** Titles with this name or id: the library's, then the provider's. */
  search(module: RootFolderModule, query: string, fileIds: readonly string[]): Promise<TitleChoicesDto>;
}

const MAX_GUESSES = 5;
const MAX_FOUND = 10;
/** Each one is a question to TMDB. */
const MAX_SERIES_DETAILS = 5;

type Found = Omit<TitleChoice, 'episodesFit'>;

const ofLibrary = (module: RootFolderModule, { id, ...title }: LibraryTitle): Found => ({
  ...title,
  titleId: id,
  posterUrl:
    module === 'music' && title.providerId !== null
      ? `https://coverartarchive.org/release-group/${title.providerId}/front-500`
      : title.posterUrl,
});

const ofProvider = (
  providerId: string | number,
  title: string,
  year: number | null,
  posterUrl: string | null,
): Found => ({
  ...{ titleId: null, providerId: String(providerId), title, year, posterUrl },
  ...{ creator: null, seasons: null },
});

const ofWork = (work: Work): Found => ({
  ...ofProvider(work.providerId, work.title, Number(work.releaseDate?.slice(0, 4)) || null, work.posterUrl),
  creator: work.creators.map(({ name }) => name).join(', ') || null,
});

const seasonsOf = ({ seasons }: TvMetadataSeries) =>
  seasons.filter(({ seasonNumber }) => seasonNumber > 0).length;

/** The id in what someone typed or pasted, also as the address of the title's page. */
export function idIn(
  module: RootFolderModule,
  query: string,
): { from: 'provider' | 'imdb'; id: string } | null {
  const provider = (id: string | undefined) =>
    id === undefined ? null : ({ from: 'provider', id } as const);
  if (module === 'music') {
    const id = /(?:^|\/)([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?![\da-f-])/i.exec(query)?.[1];
    return provider(id?.toLowerCase());
  }
  if (module === 'books') return provider(/(?:^|\/)(OL\d+W)\b/i.exec(query)?.[1]?.toUpperCase());
  const imdb = /(?:^|\/)(tt\d{2,12})\b/i.exec(query)?.[1];
  if (imdb !== undefined) return { from: 'imdb', id: imdb.toLowerCase() };
  const page = module === 'movies' ? /\/movie\/(\d{1,9})\b/ : /\/tv\/(\d{1,9})\b/;
  return provider(/^\d{1,9}$/.exec(query)?.[0] ?? page.exec(query)?.[1]);
}

/** The guesses of all files as one list: what more of them agree on comes first. */
function mergeCandidates(files: readonly FileToMatch[]): LibraryFileCandidate[] {
  const votes = new Map<string, { candidate: LibraryFileCandidate; files: number }>();
  for (const candidate of files.flatMap(({ candidates }) => candidates ?? [])) {
    const id = libraryIdOf(candidate) ?? providerIdOf(candidate);
    if (id === null) continue;
    const vote = votes.get(id);
    if (vote === undefined) votes.set(id, { candidate, files: 1 });
    else vote.files += 1;
  }
  return [...votes.values()]
    .sort((a, b) => b.files - a.files)
    .slice(0, MAX_GUESSES)
    .map(({ candidate }) => candidate);
}

const libraryIdOf = ({ movieId, seriesId, albumId, bookId }: LibraryFileCandidate) =>
  movieId ?? seriesId ?? albumId ?? bookId ?? null;

const providerIdOf = ({ tmdbId, workKey }: LibraryFileCandidate) =>
  tmdbId === null ? (workKey ?? null) : String(tmdbId);

export function createTitleFinder({ store, movies, tv, works }: TitleFinderDeps): TitleFinder {
  /** Adds how many of the files a series has an episode for, and how many seasons it has. */
  async function withEpisodes(titles: Found[], files: readonly FileToMatch[]): Promise<TitleChoice[]> {
    const numbered = files.map(({ path }) => numberedEpisodesOf(path)).filter((one) => one !== null);
    const fitting = (has: (season: number, episode: number) => boolean) =>
      numbered.length === 0
        ? null
        : {
            fit: numbered.filter(({ season, episodes }) =>
              episodes.every((episode) => has(season, episode)),
            ).length,
            of: numbered.length,
          };
    return Promise.all(
      titles.map(async (title, index) => {
        if (index >= MAX_SERIES_DETAILS) return { ...title, episodesFit: null };
        const { titleId, providerId } = title;
        // Without an answer, the title can be chosen all the same.
        const details =
          tv === null || providerId === null
            ? null
            : await tv.getSeries(Number(providerId)).catch(() => null);
        if (details !== null) {
          const { seasons } = details;
          return {
            ...title,
            seasons: seasonsOf(details),
            posterUrl: title.posterUrl ?? details.posterUrl,
            episodesFit: fitting((season, episode) =>
              seasons.some((one) => one.seasonNumber === season && episode <= one.episodeCount),
            ),
          };
        }
        if (titleId === null) return { ...title, episodesFit: null };
        const episodes = await store.episodes(titleId);
        const known = new Set(episodes.map(({ season, episode }) => `${season}x${episode}`));
        // An empty library title proves nothing about the files.
        const fits = known.size === 0 ? null : fitting((s, e) => known.has(`${s}x${e}`));
        return { ...title, episodesFit: fits };
      }),
    );
  }

  const finish = async (module: RootFolderModule, titles: Found[], files: readonly FileToMatch[]) =>
    module === 'tv'
      ? withEpisodes(titles, files)
      : titles.map((title) => ({ ...title, episodesFit: null }));

  /** Those that the library has turn into its own titles. */
  async function inLibrary(module: RootFolderModule, titles: Found[]): Promise<Found[]> {
    const ids = titles.map(({ providerId }) => providerId).filter((id) => id !== null);
    const own = new Map((await store.titles(module, { providerIds: ids })).map((t) => [t.providerId, t]));
    return titles.map((title) => {
      const mine = own.get(title.providerId);
      return mine === undefined
        ? title
        : { ...title, ...ofLibrary(module, mine), posterUrl: mine.posterUrl ?? title.posterUrl };
    });
  }

  async function byId(
    module: RootFolderModule,
    { from, id }: NonNullable<ReturnType<typeof idIn>>,
  ): Promise<Found | null> {
    if (module === 'music' || module === 'books') {
      const work = await works[module === 'music' ? 'album' : 'book'].find(id);
      return work && ofWork(work);
    }
    if (module === 'movies') {
      const tmdbId = from === 'imdb' ? (await movies?.findByImdbId(id))?.tmdbId : Number(id);
      const movie = tmdbId === undefined ? null : await movies?.getMovie(tmdbId);
      return movie
        ? ofProvider(movie.tmdbId, movie.title, toReleaseYear(movie.releaseDate), movie.posterUrl)
        : null;
    }
    const tmdbId =
      from === 'imdb' ? (await tv?.findSeriesByExternalId('imdb', id))?.tmdbId : Number(id);
    const series = tmdbId === undefined ? null : await tv?.getSeries(tmdbId);
    return series
      ? ofProvider(series.tmdbId, series.title, toReleaseYear(series.firstAiredAt), series.posterUrl)
      : null;
  }

  async function byName(module: RootFolderModule, query: string): Promise<Found[]> {
    switch (module) {
      case 'movies':
        return ((await movies?.searchMovies(query)) ?? []).map((hit) =>
          ofProvider(hit.tmdbId, hit.title, toReleaseYear(hit.releaseDate), hit.posterUrl),
        );
      case 'tv':
        return ((await tv?.searchSeries(query)) ?? []).map((hit) =>
          ofProvider(hit.tmdbId, hit.title, toReleaseYear(hit.firstAiredAt), hit.posterUrl),
        );
      case 'music':
        return (await works.album.search(query)).works.map(ofWork);
      case 'books':
        return (await works.book.search(query)).works.map(ofWork);
    }
  }

  /** What the provider has, and what went wrong instead of an exception. */
  async function ask(
    module: RootFolderModule,
    query: string,
  ): Promise<{ found: Found[]; providerError: string | null }> {
    if ((module === 'movies' && movies === null) || (module === 'tv' && tv === null)) {
      return { found: [], providerError: 'provider_not_configured' };
    }
    const id = idIn(module, query);
    try {
      return await fromProvider(async () => {
        const one = id === null ? null : await byId(module, id).catch(noneIfUnknown);
        // "1917" is a title as well as an id.
        const isOnlyId = id !== null && !/^\d+$/.test(query);
        const named = isOnlyId ? [] : await byName(module, query);
        const rest = named.filter(({ providerId }) => providerId !== one?.providerId);
        return { found: one === null ? rest : [one, ...rest], providerError: null };
      });
    } catch (error) {
      if (!(error instanceof CodedError)) throw error;
      return { found: [], providerError: error.code === 'title_not_found' ? null : error.code };
    }
  }

  return {
    async guesses(module, fileIds) {
      const files = await store.toMatch(fileIds);
      const candidates = mergeCandidates(files);
      const own = await store.titles(module, {
        ids: candidates.map(libraryIdOf).filter((id) => id !== null),
      });
      const found = await Promise.all(
        candidates.map(async (candidate) => {
          const libraryId = libraryIdOf(candidate);
          if (libraryId !== null) {
            const title = own.find(({ id }) => id === libraryId);
            // One that has left the library since is no guess any more.
            return title === undefined ? null : ofLibrary(module, title);
          }
          const id = providerIdOf(candidate)!;
          const plain = ofProvider(id, candidate.title, candidate.year, null);
          // Series get their picture together with their episodes.
          if (module !== 'movies') return plain;
          const movie = await movies?.getMovie(Number(id)).catch(() => null);
          return { ...plain, posterUrl: movie?.posterUrl ?? null };
        }),
      );
      const titles = await inLibrary(module, found.filter((one) => one !== null));
      return { titles: await finish(module, titles, files), providerError: null };
    },

    async search(module, query, fileIds) {
      const [files, { found, providerError }, own] = await Promise.all([
        store.toMatch(fileIds),
        ask(module, query),
        store.titles(module, { name: query }),
      ]);
      const hits = await inLibrary(module, found.slice(0, MAX_FOUND));
      const listed = new Set(hits.map(({ titleId }) => titleId));
      const others = own.filter(({ id }) => !listed.has(id)).map((title) => ofLibrary(module, title));
      return { titles: await finish(module, [...others, ...hits], files), providerError };
    },
  };
}

/** A provider's "no such id" is no failure of the search. */
function noneIfUnknown(error: unknown): null {
  if (typeof error === 'object' && error !== null && 'reason' in error) {
    if (error.reason === 'not_found') return null;
  }
  throw error;
}
