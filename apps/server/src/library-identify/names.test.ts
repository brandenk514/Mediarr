import { describe, expect, it } from 'vitest';
import { parseNameIds, parseSeriesIds, titleFolderOf } from './names.js';

/**
 * The provider-id tags in folder and file names (M25, issue #640): the
 * forms libraries have in their names, in any case.
 */
describe('titleFolderOf (#687 review)', () => {
  it.each([
    ['Heat.mkv', ''],
    ['Heat (1995)/Heat.mkv', 'Heat (1995)'],
    ['Action/Heat (1995)/Heat.mkv', 'Action/Heat (1995)'],
    ['Heat (1995)/VIDEO_TS/VTS_01_1.VOB', 'Heat (1995)'],
    ['Heat (1995)/BDMV/STREAM/00001.m2ts', 'Heat (1995)'],
    ['VIDEO_TS/VTS_01_1.VOB', ''],
  ])('%s is titled by "%s"', (path, folder) => {
    expect(titleFolderOf(path)).toBe(folder);
  });
});

describe('parseNameIds', () => {
  it.each([
    ['{tmdb-603}', 603],
    ['[tmdbid-603]', 603],
    ['[tmdbid=603]', 603],
    ['{TMDB-603}', 603],
    ['[TmdbId-603]', 603],
    ['[TmdbId=603]', 603],
    ['Dune (2021) {tmdb-43863} [1080p]', 43863],
  ])('reads the TMDB id in %s', (name, tmdbId) => {
    expect(parseNameIds([name])).toEqual({ tmdbId, imdbId: null });
  });

  it.each([
    ['{imdb-tt0133093}', 'tt0133093'],
    ['[imdbid-tt0133093]', 'tt0133093'],
    ['[imdbid=tt0133093]', 'tt0133093'],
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
    expect(
      parseNameIds(['A {tmdb-1} B {tmdb-2} [imdbid-tt0111111] [imdbid-tt0222222]']),
    ).toEqual({
      tmdbId: 1,
      imdbId: 'tt0111111',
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

  it('rejects an IMDb shape the client would reject (#687 review)', () => {
    // One pattern the names and the NFO read with and the TMDB client
    // sends with: a tag the cross-reference would reject with a TypeError
    // is noise, never an id — the run never sees a throw from it.
    expect(parseNameIds(['[imdbid-tt]'])).toEqual({ tmdbId: null, imdbId: null });
    expect(parseNameIds(['{imdb-tt1234567890123}'])).toEqual({ tmdbId: null, imdbId: null });
  });

  it('moves past a malformed IMDb tag to a well-formed one (#687 review)', () => {
    // The first tag of a kind whose value the rule ACCEPTS wins — a value
    // the rule rejects is noise, and the next form is tried.
    expect(
      parseNameIds(['{imdb-tt1234567890123}', '[imdbid-tt0133093]']),
    ).toEqual({ tmdbId: null, imdbId: 'tt0133093' });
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

describe('parseSeriesIds (#641)', () => {
  it.each([
    ['Doctor Who (2005) {tvdb-78804}', { tmdbId: null, imdbId: null, tvdbId: '78804' }],
    ['Doctor Who [tvdbid-78804] [tmdbid=57243]', { tmdbId: 57243, imdbId: null, tvdbId: '78804' }],
    // Sonarr's and Radarr's other form.
    ['Doctor Who [tvdb-78804] [tmdb-57243]', { tmdbId: 57243, imdbId: null, tvdbId: '78804' }],
    ['Doctor Who [imdb-tt0436992]', { tmdbId: null, imdbId: 'tt0436992', tvdbId: null }],
    ['Doctor Who {tvdb-0}', { tmdbId: null, imdbId: null, tvdbId: null }],
  ])('reads %s', (name, ids) => {
    expect(parseSeriesIds(name)).toEqual(ids);
  });
});
