import { describe, expect, it } from 'vitest';
import { parseAudiobookAudioTags, type AudiobookAudioTagFacts } from './audio-tags.js';
import { emptyAudiobookMetadata } from './metadata.js';

/**
 * What the audio files' own tags say about a book (#405): the album tag
 * leads and the title falls back on it, the narrators ride in the composer
 * tag and the authors in the artist tag, the way audiobookshelf reads the
 * first file's tags.
 */
function facts(overrides: Partial<AudiobookAudioTagFacts> = {}): AudiobookAudioTagFacts {
  return {
    title: null,
    album: null,
    artist: null,
    albumArtist: null,
    subtitle: null,
    composer: null,
    publisher: null,
    description: null,
    date: null,
    language: null,
    isbn: null,
    asin: null,
    series: null,
    seriesPart: null,
    grouping: null,
    genre: null,
    ...overrides,
  };
}

describe('parseAudiobookAudioTags', () => {
  it('lets the album tag lead, and the title fall back on it', () => {
    expect(parseAudiobookAudioTags(facts({ album: 'The Book', title: 'Chapter One' })).title).toBe('The Book');
    expect(parseAudiobookAudioTags(facts({ title: 'Chapter One' })).title).toBe('Chapter One');
    expect(parseAudiobookAudioTags(facts({ album: '  ', title: 'Chapter One' })).title).toBe('Chapter One');
  });

  it('reads the narrators from the composer tag and the authors from the artist tag', () => {
    const metadata = parseAudiobookAudioTags(
      facts({ composer: 'Andy Serkis', artist: 'J.R.R. Tolkien & Bob Woolley' }),
    );
    expect(metadata.narrators).toEqual(['Andy Serkis']);
    expect(metadata.authors).toEqual(['J.R.R. Tolkien', 'Bob Woolley']);
    // The album artist stands in for the artist.
    expect(parseAudiobookAudioTags(facts({ albumArtist: 'Someone' })).authors).toEqual(['Someone']);
  });

  it('splits the genre tag the way parseGenresString splits it', () => {
    expect(parseAudiobookAudioTags(facts({ genre: 'Fantasy/Adventure' })).genres).toEqual([
      'Fantasy',
      'Adventure',
    ]);
    expect(parseAudiobookAudioTags(facts({ genre: '   ' })).genres).toEqual([]);
  });

  it('reads the date at its own precision', () => {
    expect(parseAudiobookAudioTags(facts({ date: '2021-05-04' }))).toMatchObject({
      publishDate: '2021-05-04',
      publishPrecision: 'day',
    });
    expect(parseAudiobookAudioTags(facts({ date: '2021' }))).toMatchObject({
      publishDate: '2021-01-01',
      publishPrecision: 'year',
    });
    expect(parseAudiobookAudioTags(facts({ date: 'soon' }))).toMatchObject({
      publishDate: null,
      publishPrecision: null,
    });
  });

  it('reads the series tag with its part, and the pairing behind a ";" list', () => {
    expect(parseAudiobookAudioTags(facts({ series: 'The Long Earth', seriesPart: '3' })).series).toEqual({
      name: 'The Long Earth',
      sequence: '3',
    });
    // Every name pairs with the part beside it; the book's series is the
    // first of them.
    const paired = parseAudiobookAudioTags(
      facts({ series: 'Discworld;The Long Earth', seriesPart: '1;3' }),
    );
    expect(paired.series).toEqual({ name: 'Discworld', sequence: '1' });
    // Unequal lengths leave the pairing alone: the series tag stands whole.
    const uneven = parseAudiobookAudioTags(facts({ series: 'Discworld;The Long Earth', seriesPart: '1' }));
    expect(uneven.series).toEqual({ name: 'Discworld;The Long Earth', sequence: '1' });
  });

  it('reads the series from the grouping tag when there is no series tag', () => {
    // The entries parse in order and the first that parses is the book's,
    // the way audiobookshelf keeps them in the order they stand.
    const metadata = parseAudiobookAudioTags(facts({ grouping: 'The Long Earth #3;Other' }));
    expect(metadata.series).toEqual({ name: 'The Long Earth', sequence: '3' });
    const other = parseAudiobookAudioTags(facts({ grouping: 'Other;The Long Earth #3' }));
    expect(other.series).toEqual({ name: 'Other', sequence: null });
    // A grouping without a sequence keeps its name.
    expect(parseAudiobookAudioTags(facts({ grouping: 'Discworld' })).series).toEqual({
      name: 'Discworld',
      sequence: null,
    });
    expect(parseAudiobookAudioTags(facts({ grouping: '   ' })).series).toBeNull();
  });

  it('uppercases the ASIN and trims every value', () => {
    const metadata = parseAudiobookAudioTags(
      facts({ asin: ' b001234xyz ', publisher: '  Podium  ', isbn: ' 9780000000001 ' }),
    );
    expect(metadata).toMatchObject({ asin: 'B001234XYZ', publisher: 'Podium', isbn: '9780000000001' });
  });

  it('carries the rest of the tags through', () => {
    const metadata = parseAudiobookAudioTags(
      facts({
        subtitle: 'A Sequel',
        description: 'A synopsis.',
        language: 'eng',
      }),
    );
    expect(metadata).toMatchObject({ subtitle: 'A Sequel', description: 'A synopsis.', language: 'eng' });
  });

  it('reads the undetermined language as no language (#405 review)', () => {
    // An M4B that carries the ISO 639 "undetermined" code says no language:
    // the store keeps none rather than the code, the way the probe's
    // per-track tags already read it.
    expect(parseAudiobookAudioTags(facts({ language: 'und' })).language).toBeNull();
    expect(parseAudiobookAudioTags(facts({ language: 'UND' })).language).toBeNull();
    expect(parseAudiobookAudioTags(facts({ language: 'eng' })).language).toBe('eng');
  });

  it('says nothing for tags that are absent or empty', () => {
    expect(parseAudiobookAudioTags(facts())).toEqual(emptyAudiobookMetadata());
    expect(parseAudiobookAudioTags(facts({ title: '   ', album: '', composer: '  ' }))).toEqual(
      emptyAudiobookMetadata(),
    );
  });
});