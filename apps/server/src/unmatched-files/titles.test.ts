import { describe, expect, it, vi } from 'vitest';
import { TvMetadataError } from '@mediarr/module-tv';
import { createTitleFinder, idIn, type TitleFinderDeps } from './titles.js';
import type { LibraryTitle } from './store.js';

const SERIES = {
  ...{ tmdbId: 7, title: 'Harbor Lights', overview: null, posterUrl: '/7.jpg', backdropUrl: null },
  ...{ backdropPath: null, firstAiredAt: '1952-01-01', status: null, network: null },
  seasons: [
    { seasonNumber: 0, episodeCount: 9 },
    { seasonNumber: 1, episodeCount: 2 },
  ],
};
const HIT = { tmdbId: 7, title: 'Harbor Lights', overview: null, posterUrl: null, firstAiredAt: '1952-01-01' };
const OWN: LibraryTitle = {
  ...{ id: 'own', providerId: '7', title: 'Harbor Lights', year: 1952, creator: null },
  ...{ posterUrl: null, seasons: 1 },
};

function setUp({ own = [], ...over }: Partial<TitleFinderDeps> & { own?: LibraryTitle[] } = {}) {
  const tv = {
    searchSeries: vi.fn(async () => [HIT]),
    getSeries: vi.fn(async () => SERIES),
    findSeriesByExternalId: vi.fn(async () => ({ ...HIT, originalTitle: null, originCountries: [] })),
  };
  const finder = createTitleFinder({
    store: {
      toMatch: async () => [
        {
          path: 'Harbor Lights/S01E02.mkv',
          candidates: [
            { tmdbId: 7, movieId: null, seriesId: null, title: 'Harbor Lights', year: 1952 },
            { tmdbId: null, movieId: null, seriesId: 'lost', title: 'Gone since', year: null },
          ],
        },
        { path: 'Harbor Lights/S01E03.mkv', candidates: null },
      ],
      titles: async (_module, by) =>
        'ids' in by
          ? own.filter(({ id }) => by.ids.includes(id))
          : 'providerIds' in by
            ? own.filter(({ providerId }) => by.providerIds.includes(providerId ?? ''))
            : own,
      episodes: async () => [{ season: 1, episode: 2 }],
    },
    movies: null,
    tv,
    works: {} as TitleFinderDeps['works'],
    ...over,
  });
  return { finder, tv };
}

describe('the ids that someone can paste', () => {
  it.each([
    ['movies', 'https://www.imdb.com/title/tt0133093/?ref_=x', { from: 'imdb', id: 'tt0133093' }],
    ['movies', '603', { from: 'provider', id: '603' }],
    ['movies', 'https://www.themoviedb.org/movie/603-the-matrix', { from: 'provider', id: '603' }],
    ['tv', 'https://www.themoviedb.org/movie/603-the-matrix', null],
    ['tv', 'https://www.themoviedb.org/tv/1396', { from: 'provider', id: '1396' }],
    [
      'music',
      'https://musicbrainz.org/release-group/F5093C06-23E3-404F-AEAA-40F72885EE3A',
      { from: 'provider', id: 'f5093c06-23e3-404f-aeaa-40f72885ee3a' },
    ],
    ['books', 'https://openlibrary.org/works/OL893415W/Dune', { from: 'provider', id: 'OL893415W' }],
    ['books', 'Dune', null],
    ['movies', 'Blade Runner 2049', null],
  ] as const)('%s: %s', (module, query, id) => expect(idIn(module, query)).toEqual(id));
});

describe('the title finder', () => {
  it('says how well a guess fits, and leaves out one that is no longer in the library', async () => {
    const { titles } = await setUp().finder.guesses('tv', ['a']);
    expect(titles).toEqual([
      {
        ...{ titleId: null, providerId: '7', title: 'Harbor Lights', year: 1952, creator: null },
        ...{ posterUrl: '/7.jpg', seasons: 1, episodesFit: { fit: 1, of: 2 } },
      },
    ]);
  });

  it('shows a title once that both the library and TMDB have', async () => {
    const { titles } = await setUp({ own: [OWN] }).finder.search('tv', 'harbor', ['a']);
    expect(titles.map(({ titleId, providerId }) => [titleId, providerId])).toEqual([['own', '7']]);
  });

  it('asks for an IMDb id and nothing else', async () => {
    const { finder, tv } = setUp();
    const { titles } = await finder.search('tv', 'tt0133093', ['a']);
    expect(titles).toHaveLength(1);
    expect(tv.findSeriesByExternalId).toHaveBeenCalledWith('imdb', 'tt0133093');
    expect(tv.searchSeries).not.toHaveBeenCalled();
  });

  it('still answers with the library when TMDB fails or is not set up', async () => {
    const failing = setUp({ own: [OWN] });
    failing.tv.searchSeries.mockRejectedValue(new TvMetadataError('timeout'));
    const failed = await failing.finder.search('tv', 'harbor', ['a']);
    expect(failed.providerError).toBe('timeout');
    expect(failed.titles).toHaveLength(1);

    const without = await setUp({ own: [OWN], tv: null }).finder.search('tv', 'harbor', ['a']);
    expect(without.providerError).toBe('provider_not_configured');
    expect(without.titles[0]?.episodesFit).toEqual({ fit: 1, of: 2 });
  });
});
