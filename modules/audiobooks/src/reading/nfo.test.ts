import { describe, expect, it } from 'vitest';
import { parseAudiobookNfo } from './nfo.js';
import { emptyAudiobookMetadata } from './metadata.js';

/**
 * The audiobook NFO of #405: a line-based `key: value` text file, not the
 * KODI XML the movies and TV read. The parse is a textual pass, so there
 * is no DTD and no entity to resolve whatever the file holds.
 */
describe('parseAudiobookNfo', () => {
  it('reads the keys of a typical NFO', () => {
    const metadata = parseAudiobookNfo(
      [
        'Title: The Hobbit: There and Back Again',
        'Author: J.R.R. Tolkien',
        'Narrator: Andy Serkis',
        'Genre: Fantasy,Fiction',
        'Publisher: HarperCollins',
        'Release Date: 1937',
        'ASIN: B001234XYZ',
        'Language: eng',
      ].join('\n'),
    );
    expect(metadata).toMatchObject({
      title: 'The Hobbit',
      subtitle: 'There and Back Again',
      authors: ['J.R.R. Tolkien'],
      narrators: ['Andy Serkis'],
      genres: ['Fantasy', 'Fiction'],
      publisher: 'HarperCollins',
      publishDate: '1937-01-01',
      publishPrecision: 'year',
      asin: 'B001234XYZ',
      language: 'eng',
    });
  });

  it('keeps a title without a subtitle whole', () => {
    expect(parseAudiobookNfo('Title: 1984').title).toBe('1984');
    expect(parseAudiobookNfo('Title: 1984').subtitle).toBeNull();
  });

  it('splits several authors and narrators', () => {
    const metadata = parseAudiobookNfo('Author: Terry Pratchett, Neil Gaiman\nRead by: Stephen Briggs');
    expect(metadata.authors).toEqual(['Terry Pratchett', 'Neil Gaiman']);
    expect(metadata.narrators).toEqual(['Stephen Briggs']);
  });

  it('reads the series name and its position as two keys', () => {
    const withBoth = parseAudiobookNfo('Series Name: The Long Earth\nPosition in Series: 3');
    expect(withBoth.series).toEqual({ name: 'The Long Earth', sequence: '3' });
    // A position without a name is no series.
    expect(parseAudiobookNfo('Position in Series: 3').series).toBeNull();
    // A name carrying its own # sequence keeps both readings.
    const embedded = parseAudiobookNfo('Series Name: The Long Earth #2');
    expect(embedded.series).toEqual({ name: 'The Long Earth', sequence: '2' });
  });

  it('reads the year from the date keys the tools write', () => {
    for (const key of ['Copyright', 'Audible.com Release', 'Release Date', 'date']) {
      expect(parseAudiobookNfo(`${key}: 2021-05-04, Tantor Media`)).toMatchObject({
        publishDate: '2021-01-01',
        publishPrecision: 'year',
      });
    }
    // The last four-digit run is the year.
    expect(parseAudiobookNfo('Copyright: Publisher 1998, reissued 2003').publishDate).toBe('2003-01-01');
    // A value without a year says nothing.
    expect(parseAudiobookNfo('Copyright: All rights reserved').publishDate).toBeNull();
  });

  it('reads the unabridged and abridged keys', () => {
    expect(parseAudiobookNfo('Unabridged: yes').abridged).toBe(false);
    expect(parseAudiobookNfo('Unabridged: no').abridged).toBe(true);
    expect(parseAudiobookNfo('Abridged: no').abridged).toBe(false);
    expect(parseAudiobookNfo('Abridged: yes').abridged).toBe(true);
    expect(parseAudiobookNfo('Something: else').abridged).toBeNull();
  });

  it('reads the ISBN under its keys and the tags as a list', () => {
    expect(parseAudiobookNfo('ISBN-13: 9780000000001').isbn).toBe('9780000000001');
    expect(parseAudiobookNfo('isbn-10: 0000000000').isbn).toBe('0000000000');
    expect(parseAudiobookNfo('Tags: classic, fantasy, epic').tags).toEqual(['classic', 'fantasy', 'epic']);
  });

  it('reads the description section however it is formatted', () => {
    const metadata = parseAudiobookNfo(
      [
        'Title: Book',
        'Author: Someone',
        'Book description',
        '===========================',
        'A tale of adventure,',
        'with dragons.',
        '===========================',
      ].join('\n'),
    );
    expect(metadata.description).toBe('A tale of adventure,\nwith dragons.');
    expect(metadata.authors).toEqual(['Someone']);
  });

  it('runs the description to the file\'s end, and the rules are no content', () => {
    // The convention puts the description last; whatever follows it joins
    // the description, the way audiobookshelf's NFO reader runs it.
    const metadata = parseAudiobookNfo('Book description\nLine one.\nLine two.');
    expect(metadata.description).toBe('Line one.\nLine two.');
    const trailing = parseAudiobookNfo('Book description\n===\nText\n===\nCopyright: 2021');
    expect(trailing.description).toBe('Text\nCopyright: 2021');
    expect(trailing.publishDate).toBeNull();
  });

  it('keeps a blank description out', () => {
    expect(parseAudiobookNfo('Book description\n\n\n').description).toBeNull();
    expect(parseAudiobookNfo('Book description').description).toBeNull();
  });

  it('answers an empty source for a file without the keys', () => {
    expect(parseAudiobookNfo('')).toEqual(emptyAudiobookMetadata());
    expect(parseAudiobookNfo('just some prose\nand more prose')).toEqual(emptyAudiobookMetadata());
  });

  it('resolves no entity and no DTD, whatever the file holds', () => {
    // The scan is textual: markup-shaped text stays as written, and a
    // file carrying entity declarations or an external reference never
    // reaches out for anything.
    const metadata = parseAudiobookNfo(
      [
        '<!DOCTYPE nfo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>',
        'Title: &xxe; and &amp;lt;',
        'Description: <script>alert(1)</script>',
      ].join('\n'),
    );
    expect(metadata.title).toBe('&xxe; and &amp;lt;');
  });

  it('ignores lines that are not key: value', () => {
    const metadata = parseAudiobookNfo('Title: Book\n===\nnot a key\n: no key\nTitle2: x');
    expect(metadata.title).toBe('Book');
  });

  // The owner's CodeQL finding (#405 review): the patterns this parser ran
  // went slow on a value that holds a long run of the characters they
  // walk, and a sidecar may be 1 MiB. The scan splits on the separator's
  // position alone, so a 1 MiB file of each shape finishes.
  const MIB = 1024 * 1024;

  it('finishes on a 1 MiB run of colons in a key: value line (#405 review)', () => {
    const run = ':'.repeat(MIB);
    const metadata = parseAudiobookNfo(`Title:${run}`);
    // The first colon splits the key by its position; the run is the value.
    expect(metadata.title).toBe(run);
  });

  it('finishes on a 1 MiB run of colon-space pairs in a title (#405 review)', () => {
    const pairs = ': '.repeat(MIB / 2);
    const metadata = parseAudiobookNfo(`Title: Part${pairs}one`);
    // The first colon-space splits the title from its subtitle, by its
    // position: the pairs behind it are the subtitle's own text.
    expect(metadata.title).toBe('Part');
    expect(metadata.subtitle).toBe(`${pairs.slice(2)}one`);
  });

  it('finishes on a 1 MiB run of white space in a genre list (#405 review)', () => {
    // The shape the owner measured at seconds for 50 KiB and that ran
    // past a minute at 1 MiB: the old pattern trimmed around the comma
    // separator, and a value with one long run of white space and no
    // comma at all made it walk the run from every position. The list now
    // splits on the comma and trims each part once.
    const value = `a${' '.repeat(MIB)}b`;
    const metadata = parseAudiobookNfo(`Genre: ${value}`);
    expect(metadata.genres).toEqual([value]);
    const tags = parseAudiobookNfo(`Tags: ${value}`);
    expect(tags.tags).toEqual([value]);
  });
});