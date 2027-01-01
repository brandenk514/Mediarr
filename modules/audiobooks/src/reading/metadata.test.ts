import { describe, expect, it } from 'vitest';
import {
  dedupeNames,
  emptyAudiobookMetadata,
  foldAudiobookMetadata,
  parseGenresString,
  parseSeriesString,
  type AudiobookMetadata,
} from './metadata.js';

/**
 * The fold of #405: each source in turn overwrites what the sources
 * before it said, so the last one in the list wins, and a field the
 * source does not carry keeps what the earlier sources said.
 */
function source(overrides: Partial<AudiobookMetadata>): AudiobookMetadata {
  return { ...emptyAudiobookMetadata(), ...overrides };
}

describe('foldAudiobookMetadata', () => {
  it('keeps an empty fold empty', () => {
    expect(foldAudiobookMetadata([])).toEqual(emptyAudiobookMetadata());
    expect(foldAudiobookMetadata([emptyAudiobookMetadata()])).toEqual(emptyAudiobookMetadata());
  });

  it('lets the last source that names a field win', () => {
    const folded = foldAudiobookMetadata([
      source({ title: 'Folder Title', description: 'From the folder' }),
      source({ title: 'Tag Title' }),
      source({ title: 'Sidecar Title', publisher: 'Podium' }),
    ]);
    expect(folded.title).toBe('Sidecar Title');
    expect(folded.description).toBe('From the folder');
    expect(folded.publisher).toBe('Podium');
  });

  it('lets a null or empty value keep what the earlier sources said', () => {
    const folded = foldAudiobookMetadata([
      source({ title: 'Folder Title', asin: 'B001', genres: ['Sci-Fi'], narrators: ['Andy Serkis'] }),
      source({ title: null, asin: null, genres: [], narrators: [] }),
    ]);
    expect(folded.title).toBe('Folder Title');
    expect(folded.asin).toBe('B001');
    expect(folded.genres).toEqual(['Sci-Fi']);
    expect(folded.narrators).toEqual(['Andy Serkis']);
  });

  it('replaces a list whole, it does not merge it', () => {
    const folded = foldAudiobookMetadata([
      source({ genres: ['Sci-Fi', 'Fantasy'] }),
      source({ genres: ['Science Fiction'] }),
    ]);
    expect(folded.genres).toEqual(['Science Fiction']);
  });

  it('carries the date and its precision as one value', () => {
    // A date without a precision says nothing, and both land together.
    const half = foldAudiobookMetadata([
      source({ publishDate: '2020-05-04', publishPrecision: 'day' }),
      source({ publishDate: '2021-01-01', publishPrecision: null }),
    ]);
    expect(half).toMatchObject({ publishDate: '2020-05-04', publishPrecision: 'day' });
    const both = foldAudiobookMetadata([source({ publishDate: '2020-05-04', publishPrecision: 'day' })]);
    expect(both).toMatchObject({ publishDate: '2020-05-04', publishPrecision: 'day' });
  });

  it('lets a later source overwrite the date and the precision together', () => {
    const folded = foldAudiobookMetadata([
      source({ publishDate: '2020-05-04', publishPrecision: 'day' }),
      source({ publishDate: '1998-01-01', publishPrecision: 'year' }),
    ]);
    expect(folded).toMatchObject({ publishDate: '1998-01-01', publishPrecision: 'year' });
  });

  it('takes the chapters of the last source that carries them', () => {
    const audio = {
      chapters: [{ startMs: 0, endMs: 1000, title: 'One' }],
      source: 'embedded' as const,
    };
    const sidecar = {
      chapters: [{ startMs: 0, endMs: 2000, title: 'Edited' }],
      source: 'metadata_json' as const,
    };
    expect(foldAudiobookMetadata([source({ chapters: audio }), source({})]).chapters).toBe(audio);
    expect(foldAudiobookMetadata([source({ chapters: audio }), source({ chapters: sidecar })]).chapters).toBe(
      sidecar,
    );
    // An empty chapter set says nothing and keeps what the earlier said.
    const empty = { chapters: [], source: 'file' as const };
    expect(foldAudiobookMetadata([source({ chapters: audio }), source({ chapters: empty })]).chapters).toBe(
      audio,
    );
  });

  it('keeps a locked-adjacent field like explicit and abridged per source', () => {
    const folded = foldAudiobookMetadata([
      source({ explicit: true, abridged: false }),
      source({ explicit: false }),
    ]);
    expect(folded).toMatchObject({ explicit: false, abridged: false });
  });
});

describe('parseGenresString', () => {
  it.each([
    [null, []],
    ['', []],
    ['   ', []],
    ['Sci-Fi', ['Sci-Fi']],
    ['Sci-Fi/Fantasy', ['Sci-Fi', 'Fantasy']],
    ['Sci-Fi/Fantasy/Adventure', ['Sci-Fi', 'Fantasy', 'Adventure']],
    ['Sci-Fi//Fantasy', ['Sci-Fi', 'Fantasy']],
    ['Sci-Fi;Fantasy', ['Sci-Fi', 'Fantasy']],
    [' Sci-Fi / Fantasy ', ['Sci-Fi', 'Fantasy']],
    ['Sci-Fi ; Fantasy', ['Sci-Fi', 'Fantasy']],
  ])('splits %j into %j', (value, expected) => {
    expect(parseGenresString(value)).toEqual(expected);
  });

  it('lets the first separator kind it carries decide the split', () => {
    // "/" is checked before ";", so the ";" stays inside a part.
    expect(parseGenresString('a;b/c')).toEqual(['a;b', 'c']);
  });
});

describe('parseSeriesString', () => {
  it.each([
    ['', null],
    ['   ', null],
    ['The Hobbit', { name: 'The Hobbit', sequence: null }],
    ['The Hobbit #1', { name: 'The Hobbit', sequence: '1' }],
    ['The Hobbit #1a', { name: 'The Hobbit', sequence: '1a' }],
    // A space behind the " #" is no sequence tail: the whole string is the name.
    ['Discworld #  2', { name: 'Discworld #  2', sequence: null }],
    ['A #1 #2', { name: 'A #1', sequence: '2' }],
  ])('reads %j as %j', (value, expected) => {
    expect(parseSeriesString(value)).toEqual(expected);
  });
});

describe('dedupeNames', () => {
  it('trims, drops the empty and the repeats, and keeps the first spelling', () => {
    expect(dedupeNames([' Andy Serkis ', 'and', 'Andy Serkis', '', 42, null, '  '])).toEqual([
      'Andy Serkis',
      'and',
    ]);
    expect(dedupeNames([])).toEqual([]);
  });
});