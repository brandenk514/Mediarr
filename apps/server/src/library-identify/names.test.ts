import { describe, expect, it } from 'vitest';
import { parseNameIds } from './names.js';

/**
 * The provider-id tags in folder and file names (M25, issue #640): the
 * forms Plex and Jellyfin write into library names, in any case.
 */
describe('parseNameIds', () => {
  it.each([
    ['{tmdb-603}', 603],
    ['[tmdbid-603]', 603],
    ['{TMDB-603}', 603],
    ['[TmdbId-603]', 603],
    ['Dune (2021) {tmdb-43863} [1080p]', 43863],
  ])('reads the TMDB id in %s', (name, tmdbId) => {
    expect(parseNameIds([name])).toEqual({ tmdbId, imdbId: null });
  });

  it.each([
    ['{imdb-tt0133093}', 'tt0133093'],
    ['[imdbid-tt0133093]', 'tt0133093'],
    ['{IMDb-tt0133093}', 'tt0133093'],
    ['The Matrix {imdb-tt0133093} 1999', 'tt0133093'],
  ])('reads the IMDb id in %s', (name, imdbId) => {
    expect(parseNameIds([name])).toEqual({ tmdbId: null, imdbId });
  });

  it('takes the folder before the file', () => {
    expect(parseNameIds(['Dune {tmdb-43863}', 'Dune.2021.{tmdb-999}.mkv'])).toEqual({
      tmdbId: 43863,
      imdbId: null,
    });
  });

  it('takes the first tag of a kind within one name', () => {
    expect(parseNameIds(['A {tmdb-1} B {tmdb-2} [imdbid-tt1] [imdbid-tt2]'])).toEqual({
      tmdbId: 1,
      imdbId: 'tt1',
    });
  });

  it('mixes the kinds across the folder and the file', () => {
    expect(parseNameIds(['The Matrix {imdb-tt0133093}', 'The.Matrix.1999.{tmdb-603}.mkv'])).toEqual(
      { tmdbId: 603, imdbId: 'tt0133093' },
    );
  });

  it('rejects ids that are not positive integers the table holds', () => {
    expect(parseNameIds(['{tmdb-0}'])).toEqual({ tmdbId: null, imdbId: null });
    expect(parseNameIds(['{tmdb-99999999999}'])).toEqual({ tmdbId: null, imdbId: null });
    expect(parseNameIds(['{imdb-133093}'])).toEqual({ tmdbId: null, imdbId: null });
  });

  it('answers nulls for names that carry no tag, and skips missing ones', () => {
    expect(parseNameIds(['Dune (2021)', 'Dune.2021.1080p.BluRay.x264.mkv'])).toEqual({
      tmdbId: null,
      imdbId: null,
    });
    expect(parseNameIds([null, '{tmdb-603}'])).toEqual({ tmdbId: 603, imdbId: null });
    expect(parseNameIds([])).toEqual({ tmdbId: null, imdbId: null });
  });
});