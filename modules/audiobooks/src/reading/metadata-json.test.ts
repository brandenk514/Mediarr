import { describe, expect, it } from 'vitest';
import { parseAudiobookMetadataJson } from './metadata-json.js';
import { emptyAudiobookMetadata } from './metadata.js';

/**
 * Audiobookshelf's `metadata.json` of #405: the edits people keep after
 * moving over from audiobookshelf. Every key is validated by the type
 * audiobookshelf's own reader expects — a key of the wrong shape drops and
 * the rest survive, and a file that is not JSON is no sidecar.
 */
describe('parseAudiobookMetadataJson', () => {
  it('reads a typical file', () => {
    const metadata = parseAudiobookMetadataJson(
      JSON.stringify({
        title: 'The Hobbit',
        subtitle: 'There and Back Again',
        publishedYear: '1937',
        publishedDate: '1937-09-21',
        publisher: 'Allen & Unwin',
        description: 'A tale of adventure.',
        isbn: '9780261103283',
        asin: 'b001234xyz',
        language: 'eng',
        tags: ['classic', 'classic'],
        authors: ['J.R.R. Tolkien'],
        narrators: ['Andy Serkis', 'Rob Inglis'],
        series: ['Middle-earth #1'],
        genres: ['Fantasy'],
        explicit: false,
        abridged: false,
      }),
    );
    expect(metadata).toMatchObject({
      title: 'The Hobbit',
      subtitle: 'There and Back Again',
      // The date after the year: the full date wins, with its precision.
      publishDate: '1937-09-21',
      publishPrecision: 'day',
      publisher: 'Allen & Unwin',
      description: 'A tale of adventure.',
      isbn: '9780261103283',
      asin: 'B001234XYZ',
      language: 'eng',
      tags: ['classic'],
      authors: ['J.R.R. Tolkien'],
      narrators: ['Andy Serkis', 'Rob Inglis'],
      series: { name: 'Middle-earth', sequence: '1' },
      genres: ['Fantasy'],
      explicit: false,
      abridged: false,
    });
  });

  it('reads the year alone at its own precision', () => {
    expect(parseAudiobookMetadataJson(JSON.stringify({ publishedYear: '2021' }))).toMatchObject({
      publishDate: '2021-01-01',
      publishPrecision: 'year',
    });
  });

  it('drops a key of the wrong shape and keeps the rest', () => {
    const metadata = parseAudiobookMetadataJson(
      JSON.stringify({ title: 'Book', authors: 'not a list', narrators: ['Someone'], explicit: 'yes please' }),
    );
    expect(metadata).toMatchObject({ title: 'Book', narrators: ['Someone'], explicit: null });
    expect(metadata?.authors).toEqual([]);
  });

  it('reads numbers as strings and the string flags as booleans', () => {
    const metadata = parseAudiobookMetadataJson(
      JSON.stringify({ isbn: 9780261103283, explicit: 'true', abridged: 'FALSE' }),
    );
    expect(metadata).toMatchObject({ isbn: '9780261103283', explicit: true, abridged: false });
  });

  it('lets a JSON null say nothing, it does not clear', () => {
    const metadata = parseAudiobookMetadataJson(JSON.stringify({ title: null, authors: null, genres: null }));
    expect(metadata).toMatchObject({ title: null, authors: [], genres: [] });
  });

  it('reads the chapters in seconds, to milliseconds', () => {
    const metadata = parseAudiobookMetadataJson(
      JSON.stringify({
        chapters: [
          { start: 0, end: 1832.5, title: 'One' },
          { start: 1832.5, end: 3700, title: 'Two' },
        ],
      }),
    );
    expect(metadata?.chapters).toEqual({
      source: 'metadata_json',
      chapters: [
        { startMs: 0, endMs: 1832500, title: 'One' },
        { startMs: 1832500, endMs: 3700000, title: 'Two' },
      ],
    });
  });

  it('makes one bad chapter entry unmake the whole list', () => {
    // The way audiobookshelf's cleanChaptersArray answers null: the book
    // keeps the chapters the audio files carry.
    for (const bad of [
      { start: '0', end: 10, title: 'Text time' },
      { start: 0, end: null, title: 'No end' },
      { start: 0, end: 10, title: '' },
      { start: 0, end: 10 },
      'not an object',
    ]) {
      const metadata = parseAudiobookMetadataJson(
        JSON.stringify({ chapters: [{ start: 0, end: 10, title: 'Good' }, bad] }),
      );
      expect(metadata?.chapters, JSON.stringify(bad)).toBeNull();
    }
  });

  it('skips an empty chapter list: it is no sidecar\'s chapters to fold', () => {
    expect(parseAudiobookMetadataJson(JSON.stringify({ chapters: [] }))?.chapters).toBeNull();
    expect(parseAudiobookMetadataJson(JSON.stringify({ chapters: null }))?.chapters).toBeNull();
  });

  it('answers null for a file that is not JSON, or not an object', () => {
    expect(parseAudiobookMetadataJson('not json')).toBeNull();
    expect(parseAudiobookMetadataJson('[]')).toBeNull();
    expect(parseAudiobookMetadataJson('"a string"')).toBeNull();
    expect(parseAudiobookMetadataJson('')).toBeNull();
  });

  it('answers an empty source for a file without the keys', () => {
    expect(parseAudiobookMetadataJson('{}')).toEqual(emptyAudiobookMetadata());
    expect(parseAudiobookMetadataJson(JSON.stringify({ unknownKey: 'x' }))).toEqual(
      emptyAudiobookMetadata(),
    );
  });

  it('reads the old shape that nests the keys under metadata', () => {
    const metadata = parseAudiobookMetadataJson(
      JSON.stringify({ metadata: { title: 'Nested', narrators: ['Someone'] }, publishedYear: '2020' }),
    );
    expect(metadata).toMatchObject({ title: 'Nested', narrators: ['Someone'], publishDate: '2020-01-01' });
  });

  it('takes the first series that parses, as a Name #1 string', () => {
    // The entries stand in their order; a plain name parses too, and the
    // first one is the book's series.
    const metadata = parseAudiobookMetadataJson(JSON.stringify({ series: ['The Long Earth #3', 'no sequence'] }));
    expect(metadata?.series).toEqual({ name: 'The Long Earth', sequence: '3' });
    // A file whose series carry no sequence keeps the first name.
    const bare = parseAudiobookMetadataJson(JSON.stringify({ series: ['Discworld'] }));
    expect(bare?.series).toEqual({ name: 'Discworld', sequence: null });
  });
});