import { describe, expect, it } from 'vitest';
import {
  foldTitle,
  isDiscFileName,
  parseMovieQuality,
  parseMovieTitle,
  parseMovieYear,
} from './filename.js';

describe('parseMovieQuality', () => {
  it('grades a fully-tokened scene filename', () => {
    expect(parseMovieQuality('/movies/The.Matrix.1999.1080p.BluRay.x264.mkv')).toEqual({
      resolution: '1080p',
      source: 'bluray',
      gradedFrom: 'filename',
    });
  });

  it('folds release separators and case (WEB-DL → web)', () => {
    expect(parseMovieQuality('Movie.2020.720p.WEB-DL.mkv')).toEqual({
      resolution: '720p',
      source: 'web',
      gradedFrom: 'filename',
    });
    expect(parseMovieQuality('movie 1080p amzn webrip')?.source).toBe('web');
  });

  it('stays ungraded when only one side is present — never guessed', () => {
    expect(parseMovieQuality('Movie.1080p.mkv')).toBeNull();
    expect(parseMovieQuality('Movie.BluRay.mkv')).toBeNull();
    expect(parseMovieQuality('Movie.mkv')).toBeNull();
  });

  it('never matches pixel counts or release-group tokens', () => {
    expect(parseMovieQuality('Movie.1920x1080.bluray.mkv')).toBeNull();
    expect(parseMovieQuality('Movie.1080p.x264-group.mkv')).toBeNull();
  });

  it('lets the first occurrence of a token kind win', () => {
    expect(parseMovieQuality('Movie.1080p.bluray.720p.dvd.mkv')).toEqual({
      resolution: '1080p',
      source: 'bluray',
      gradedFrom: 'filename',
    });
  });

  it('handles Windows-style paths and spaces', () => {
    expect(parseMovieQuality('C:\\movies\\Some Movie 2019 2160p WEB.mkv')).toEqual({
      resolution: '2160p',
      source: 'web',
      gradedFrom: 'filename',
    });
  });
});

describe('parseMovieYear', () => {
  it('extracts a parenthesized year (the Radarr/Sonarr convention)', () => {
    expect(parseMovieYear('/movies/The Matrix (1999)/The Matrix (1999).mkv')).toBe(1999);
  });

  it('extracts a scene-style year between release tokens', () => {
    expect(parseMovieYear('The.Matrix.1999.1080p.BluRay.x264.mkv')).toBe(1999);
    expect(parseMovieYear('Movie 2020 WEB-DL.mkv')).toBe(2020);
  });

  it('returns null when there is no year token', () => {
    expect(parseMovieYear('Movie.1080p.BluRay.mkv')).toBeNull();
    expect(parseMovieYear('No.Year.here.mkv')).toBeNull();
  });

  it('keeps quality tokens and pixel counts out of the year', () => {
    expect(parseMovieYear('Movie.1920x1080.bluray.mkv')).toBeNull();
    expect(parseMovieYear('Movie.2160p.x264.mkv')).toBeNull();
  });

  it('requires digit/letter boundaries — glued digits never parse', () => {
    expect(parseMovieYear('Movie1999.mkv')).toBeNull();
    expect(parseMovieYear('2012.mkv')).toBe(2012); // a title that IS the year: documented
  });

  it('stays inside the 18xx–20xx range', () => {
    expect(parseMovieYear('Movie 2100.mkv')).toBeNull();
    expect(parseMovieYear('Movie 1799.mkv')).toBeNull();
    expect(parseMovieYear('Movie 1985.mkv')).toBe(1985);
  });

  it('lets the first year token win', () => {
    expect(parseMovieYear('Sequel 1999 part 2000.mkv')).toBe(1999);
  });

  it('prefers the release year when a year is part of the title', () => {
    expect(parseMovieYear('Blade.Runner.2049.2017.1080p.mkv')).toBe(2017);
    expect(parseMovieYear('Wonder.Woman.1984.2020.WEB-DL.mkv')).toBe(2020);
    expect(parseMovieYear('Blade Runner 2049 (2017).mkv')).toBe(2017);
  });

  it('keeps the release year ahead of a remaster year or a range end', () => {
    expect(parseMovieYear('Movie (1999) - 2019 Remaster.mkv')).toBe(1999);
    expect(parseMovieYear('Movie (1999) (2019 Remaster).mkv')).toBe(1999);
    expect(parseMovieYear('Movie.1999.2019.Remastered.1080p.mkv')).toBe(1999);
    expect(parseMovieYear('The Dark Knight Trilogy (2005-2012).mkv')).toBe(2005);
    expect(parseMovieYear('Nirvana.Live.1989-1994.1080p.mkv')).toBe(1989);
    // A remaster with a single year still has that year.
    expect(parseMovieYear('Movie.1999.Remastered.mkv')).toBe(1999);
  });

  it('handles Windows-style paths', () => {
    expect(parseMovieYear('C:\\movies\\Some Movie 1998.mkv')).toBe(1998);
  });
});

describe('parseMovieTitle (#32 download import)', () => {
  it('cuts the release name at the year token and strips quality tokens', () => {
    expect(parseMovieTitle('/movies/The.Matrix.1999.1080p.BluRay.x264.mkv')).toBe('The Matrix');
    expect(parseMovieTitle('Movie 2020 WEB-DL.mkv')).toBe('Movie');
  });

  it('handles the parenthesized-year convention', () => {
    expect(parseMovieTitle('/movies/The Matrix (1999)/The Matrix (1999).mkv')).toBe('The Matrix');
  });

  it('strips quality tokens when there is no year', () => {
    expect(parseMovieTitle('Movie.Name.1080p.WEB-DL.mkv')).toBe('Movie Name');
    expect(parseMovieTitle('2012.1080p.BluRay.x264-GRP')).toBe('2012');
  });

  it('cuts a year-less name at the resolution (#286)', () => {
    expect(parseMovieTitle('Dune.1080p.BluRay.x264-GRP')).toBe('Dune');
    expect(parseMovieTitle('Dune.WEB-DL.2160p.EVO')).toBe('Dune');
    expect(parseMovieTitle('Dune_1080p_BluRay_x264-GRP.mkv')).toBe('Dune');
  });

  it('keeps interior hyphens and strips pixel counts', () => {
    expect(parseMovieTitle('Spider-Man.1080p.mkv')).toBe('Spider-Man');
    expect(parseMovieTitle('Movie.1920x1080.1080p.mkv')).toBe('Movie');
  });

  it('keeps a title that IS the year', () => {
    expect(parseMovieTitle('2012.mkv')).toBe('2012');
  });

  it('keeps a year that is part of the title when followed by a release year', () => {
    expect(parseMovieTitle('Blade.Runner.2049.2017.1080p.mkv')).toBe('Blade Runner 2049');
    expect(parseMovieTitle('Wonder.Woman.1984.2020.WEB-DL.mkv')).toBe('Wonder Woman 1984');
    expect(parseMovieTitle('Blade Runner 2049 (2017).mkv')).toBe('Blade Runner 2049');
  });

  it('drops remaster years and year ranges from the title', () => {
    expect(parseMovieTitle('Movie (1999) - 2019 Remaster.mkv')).toBe('Movie');
    expect(parseMovieTitle('Movie (1999) (2019 Remaster).mkv')).toBe('Movie');
    expect(parseMovieTitle('Movie.1999.2019.Remastered.1080p.mkv')).toBe('Movie');
    expect(parseMovieTitle('The Dark Knight Trilogy (2005-2012).mkv')).toBe(
      'The Dark Knight Trilogy',
    );
    expect(parseMovieTitle('Nirvana.Live.1989-1994.1080p.mkv')).toBe('Nirvana Live');
  });

  it('preserves original case', () => {
    expect(parseMovieTitle('/movies/The.Matrix.Reloaded.2003.1080p.mkv')).toBe(
      'The Matrix Reloaded',
    );
  });

  it('returns null when nothing survives cleanup', () => {
    expect(parseMovieTitle('1080p.WEB-DL.mkv')).toBeNull();
  });

  it('handles Windows-style paths', () => {
    expect(parseMovieTitle('C:\\movies\\Some Movie 1998 1080p.mkv')).toBe('Some Movie');
  });
});

describe('id tags and disc names (#687 review)', () => {
  it('reads no title or year from an id tag', () => {
    expect(parseMovieTitle('Heat {tmdb-949}.mkv')).toBe('Heat');
    expect(parseMovieTitle('Heat [tmdbid=949].mkv')).toBe('Heat');
    expect(parseMovieTitle('Heat {imdb-tt0113277}.1080p.mkv')).toBe('Heat');
    expect(parseMovieYear('Heat {tmdb-1995}.mkv')).toBeNull();
    expect(parseMovieYear('Heat (1995) {tmdb-2001}.mkv')).toBe(1995);
  });

  it('knows the names that every disc has', () => {
    for (const name of ['VTS_01_1.VOB', 'VIDEO_TS.VOB', 'video/00001.m2ts']) {
      expect(isDiscFileName(name)).toBe(true);
    }
    for (const name of ['Heat.vob', '1917.m2ts', '00001.mkv']) {
      expect(isDiscFileName(name)).toBe(false);
    }
  });
});

describe('foldTitle (#687 review)', () => {
  it('drops an apostrophe the way release names do', () => {
    const release = parseMovieTitle('Schindlers.List.1993.1080p.BluRay.x264.mkv') ?? '';
    expect(foldTitle("Schindler's List")).toBe(foldTitle(release));
    expect(foldTitle('Schindler\u2019s List')).toBe(foldTitle(release));
  });

  it('keeps the marks that tell titles of other scripts apart', () => {
    expect(foldTitle('दिल')).not.toBe(foldTitle('दाल'));
    expect(foldTitle('ดี')).not.toBe(foldTitle('ดู'));
    expect(foldTitle('ビール')).not.toBe(foldTitle('ビル'));
    expect(foldTitle('ビール')).not.toBe(foldTitle('ヒール'));
    expect(foldTitle('Ёлки')).toBe(foldTitle('Елки'));
    expect(foldTitle('❤️')).toBe('');
  });

  it('folds case, punctuation, accents and repeated spaces to one form', () => {
    // The fold both sides go through: a scene name, a library title and an
    // NFO title for the same movie fold to the same string.
    expect(foldTitle('The Matrix')).toBe(foldTitle('the.matrix'));
    expect(foldTitle('The Matrix')).toBe(foldTitle('THE  MATRIX '));
    expect(foldTitle("Spider-Man")).toBe(foldTitle('spider man'));
    expect(foldTitle('Amélie')).toBe(foldTitle('AMÉLIE'));
    // A ligature is one letter, not a decomposable accent: it stays.
    expect(foldTitle('Cœur')).toBe(foldTitle('cœur'));
    expect(foldTitle('  a   b  ')).toBe('a b');
  });

  it('folds titles that differ only in what a file name cannot hold', () => {
    // A file name cannot carry every character a library title can — the
    // fold is what lets the two meet (#687 review).
    expect(foldTitle(parseMovieTitle('The.Matrix.1999.1080p.BluRay.x264.mkv') ?? '')).toBe(
      foldTitle('The Matrix'),
    );
    expect(foldTitle(parseMovieTitle('Amelie.2001.1080p.mkv') ?? '')).toBe(foldTitle('Amélie'));
  });

  it('keeps letters and numbers of any script, and folds to nothing only when nothing is left', () => {
    expect(foldTitle('2012')).toBe('2012');
    // Letters of every script survive: Hangul decomposes under NFD into
    // its letters — the fold keeps them; it strips diacritics and
    // punctuation, never the script. Composed and decomposed spellings
    // of one title fold to one form, which is what matching needs.
    expect(foldTitle('기생충')).toBe(foldTitle('기생충'.normalize('NFD')));
    expect(foldTitle('기생충')).not.toBe('');
    // Every character was punctuation: the fold proves the title empty —
    // callers drop such claims rather than match on nothing.
    expect(foldTitle('...')).toBe('');
    expect(foldTitle('')).toBe('');
  });
});