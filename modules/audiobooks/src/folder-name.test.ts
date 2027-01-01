import { describe, expect, it } from 'vitest';
import { parseAudiobookName, parseDiscFolderName, parseTrackNumber, splitCredits } from './folder-name.js';
import type { AudiobookNameOptions } from './folder-name.js';

/**
 * The naming rules of #404, following audiobookshelf's conventions. The
 * options drive the two settings the folder name itself cannot decide:
 * the subtitle split is behind `subtitleFromFolder` (off by default), and
 * a sequence number is only a number inside a series folder
 * (`allowSequence`).
 */
const PLAIN: AudiobookNameOptions = { subtitleFromFolder: false, allowSequence: false };
const IN_SERIES: AudiobookNameOptions = { subtitleFromFolder: false, allowSequence: true };
const WITH_SUBTITLE: AudiobookNameOptions = { subtitleFromFolder: true, allowSequence: false };

describe('splitCredits', () => {
  it('keeps the order of an ampersand credit list (#404 review)', () => {
    expect(splitCredits('Terry Pratchett & Neil Gaiman')).toEqual(['Terry Pratchett', 'Neil Gaiman']);
    expect(splitCredits('Neil Gaiman & Terry Pratchett')).toEqual(['Neil Gaiman', 'Terry Pratchett']);
  });

  it('splits on commas too, and mixes both', () => {
    expect(splitCredits('Andy Serkis, Dav Porter')).toEqual(['Andy Serkis', 'Dav Porter']);
    expect(splitCredits('A & B, C')).toEqual(['A', 'B', 'C']);
  });

  it('inverts a "Last, First" list (#404 review)', () => {
    // The first entry is a surname with no space of its own: the list is
    // "Last, First" and each pair inverts.
    expect(splitCredits('Tolkien, J.R.R.')).toEqual(['J.R.R. Tolkien']);
    expect(splitCredits('Kishimi, Ichiro & Koga, Fumitake')).toEqual([
      'Ichiro Kishimi',
      'Fumitake Koga',
    ]);
    // A first entry with a space is a name as it comes.
    expect(splitCredits('Terry Pratchett, Neil Gaiman')).toEqual(['Terry Pratchett', 'Neil Gaiman']);
  });

  it('splits a list on the separator it uses (#404 review)', () => {
    expect(splitCredits('A; B')).toEqual(['A', 'B']);
    expect(splitCredits('A and B')).toEqual(['A', 'B']);
    // A chunk that carries an empty entry keeps its parts as they come,
    // even when the first one is a surname's shape.
    expect(splitCredits('A, , B & B')).toEqual(['A', 'B']);
  });

  it('keeps a CJK list as it comes (#404 review)', () => {
    // The commas inside one CJK list are not credit separators.
    expect(splitCredits('王小明, 李四')).toEqual(['王小明', '李四']);
  });

  it('drops empty entries and repeats', () => {
    expect(splitCredits('')).toEqual([]);
    expect(splitCredits('  ')).toEqual([]);
    expect(splitCredits('A & A')).toEqual(['A']);
    expect(splitCredits('A, , B & B')).toEqual(['A', 'B']);
  });
});

describe('parseAudiobookName', () => {
  it('reads a plain folder name as the title', () => {
    expect(parseAudiobookName('The Hobbit', PLAIN)).toEqual({
      title: 'The Hobbit',
      subtitle: null,
      asin: null,
      year: null,
      sequence: null,
      narrators: [],
    });
  });

  it('reads a bracketed ASIN and upper-cases it', () => {
    const parsed = parseAudiobookName('The Hobbit [B0015T963C]', PLAIN);
    expect(parsed.asin).toBe('B0015T963C');
    expect(parsed.title).toBe('The Hobbit');
    expect(parseAudiobookName('[b0015t963c] The Hobbit', PLAIN).asin).toBe('B0015T963C');
  });

  it('keeps a bracketed token that is not an ASIN shape', () => {
    // Ten characters but no B0 prefix: a tag, not an identifier.
    const parsed = parseAudiobookName('The Hobbit [Unabridged]', PLAIN);
    expect(parsed.asin).toBeNull();
    expect(parsed.title).toBe('The Hobbit [Unabridged]');
    // A shorter tag never matched the shape at all.
    expect(parseAudiobookName('The Hobbit [FLAC]', PLAIN).title).toBe('The Hobbit [FLAC]');
  });

  it('reads the trailing narrator token, in credit order', () => {
    const parsed = parseAudiobookName('The Hobbit {Andy Serkis}', PLAIN);
    expect(parsed.narrators).toEqual(['Andy Serkis']);
    expect(parsed.title).toBe('The Hobbit');
    expect(parseAudiobookName('Good Omens {Nigel Glynn & Michael Fenton Stevens}', PLAIN).narrators).toEqual([
      'Nigel Glynn',
      'Michael Fenton Stevens',
    ]);
  });

  it('leaves a braced token that is not trailing', () => {
    const parsed = parseAudiobookName('The Hobbit {Andy Serkis} Complete', PLAIN);
    expect(parsed.narrators).toEqual([]);
    expect(parsed.title).toBe('The Hobbit {Andy Serkis} Complete');
  });

  it('reads the year from a prefix, with or without brackets', () => {
    expect(parseAudiobookName('1980 - Title', PLAIN)).toMatchObject({ year: 1980, title: 'Title' });
    expect(parseAudiobookName('(1980) - Title', PLAIN)).toMatchObject({ year: 1980, title: 'Title' });
    expect(parseAudiobookName('(1980) Title', PLAIN)).toMatchObject({ year: 1980, title: 'Title' });
    expect(parseAudiobookName('1980 – Title', PLAIN)).toMatchObject({ year: 1980, title: 'Title' });
  });

  it('keeps a bare four-digit number as the title it is', () => {
    // "1984" without its separator is the book, not its year (#404).
    expect(parseAudiobookName('1984', PLAIN)).toMatchObject({ year: null, title: '1984' });
    expect(parseAudiobookName('1984 Orwell', PLAIN)).toMatchObject({ year: null, title: '1984 Orwell' });

    // A year that reads as 0000 names no year the date columns keep —
    // Postgres answers 22008 — so the token comes off the title, and no
    // year lands (#405 review).
    expect(parseAudiobookName('(0000) - Title', PLAIN)).toMatchObject({ year: null, title: 'Title' });
    expect(parseAudiobookName('0000 - Title', PLAIN)).toMatchObject({ year: null, title: 'Title' });
  });

  it('reads a keyword sequence only with a series folder', () => {
    expect(parseAudiobookName('Vol 3 Title', IN_SERIES)).toMatchObject({ sequence: '3', title: 'Title' });
    expect(parseAudiobookName('Volume 2 - Title', IN_SERIES)).toMatchObject({ sequence: '2', title: 'Title' });
    expect(parseAudiobookName('Book 1 Title', IN_SERIES)).toMatchObject({ sequence: '1', title: 'Title' });
    expect(parseAudiobookName('#4 Title', IN_SERIES)).toMatchObject({ sequence: '4', title: 'Title' });
    // Without the series folder the tokens stay part of the title (#404).
    expect(parseAudiobookName('Vol 3 Title', PLAIN)).toMatchObject({ sequence: null, title: 'Vol 3 Title' });
  });

  it('reads a bare sequence number only with its separator', () => {
    expect(parseAudiobookName('6. Title', IN_SERIES)).toMatchObject({ sequence: '6', title: 'Title' });
    expect(parseAudiobookName('0.5 - Title', IN_SERIES)).toMatchObject({ sequence: '0.5', title: 'Title' });
    // "101 Dalmatians" is a title that starts with a number (#404).
    expect(parseAudiobookName('101 Dalmatians', IN_SERIES)).toMatchObject({
      sequence: null,
      title: '101 Dalmatians',
    });
    expect(parseAudiobookName('101 Dalmatians', PLAIN)).toMatchObject({
      sequence: null,
      title: '101 Dalmatians',
    });
  });

  it('reads the sequence and the year a folder carries together (#404 review)', () => {
    expect(parseAudiobookName('Vol 1 - 1994 - Wizards First Rule', IN_SERIES)).toMatchObject({
      sequence: '1',
      year: 1994,
      title: 'Wizards First Rule',
    });
    expect(parseAudiobookName('1995 - Book 2 - Stone of Tears', IN_SERIES)).toMatchObject({
      sequence: '2',
      year: 1995,
      title: 'Stone of Tears',
    });
  });

  it('reads a range and a trailing keyword number (#404 review)', () => {
    // A range carries no spaces around its dash, and is one sequence
    // value — behind its spaced separator, like a bare number (#404
    // review).
    expect(parseAudiobookName('1-3 - Omnibus', IN_SERIES)).toMatchObject({
      sequence: '1-3',
      title: 'Omnibus',
    });
    expect(parseAudiobookName('Vol 1-3 Title', IN_SERIES)).toMatchObject({
      sequence: '1-3',
      title: 'Title',
    });
    // The number may sit at the end, behind its separator.
    expect(parseAudiobookName('Blood of the Fold - Volume 3', IN_SERIES)).toMatchObject({
      sequence: '3',
      title: 'Blood of the Fold',
    });
  });

  it('keeps a number that runs into more of itself as the title (#404 review)', () => {
    // "11.22.63", "1-1984" and "9-1-1 Emergency" carry a longer number —
    // a version, a year, a callsign — not a sequence: a number or range
    // without a keyword counts only behind " - " or ". ", with the space
    // (#404 review).
    expect(parseAudiobookName('11.22.63', IN_SERIES)).toMatchObject({
      sequence: null,
      title: '11.22.63',
    });
    expect(parseAudiobookName('1-1984', IN_SERIES)).toMatchObject({
      sequence: null,
      title: '1-1984',
    });
    expect(parseAudiobookName('9-1-1 Emergency', IN_SERIES)).toMatchObject({
      sequence: null,
      title: '9-1-1 Emergency',
    });
    // A range whose separator lacks the spaces stays a title too.
    expect(parseAudiobookName('1-3 Title', IN_SERIES)).toMatchObject({
      sequence: null,
      title: '1-3 Title',
    });
  });

  it('reads a spaced dash as a separator, not part of a number (#404 review)', () => {
    // "3 - 11.22.63" is the number 3 and the title "11.22.63": a range's
    // dash carries no spaces around it, so the spaced form cannot ride
    // along inside a number.
    expect(parseAudiobookName('3 - 11.22.63', IN_SERIES)).toMatchObject({
      sequence: '3',
      title: '11.22.63',
    });
  });

  it('collapses every run of white space before the tokens run (#404 review)', () => {
    // CodeQL's polynomial-regex query measures a folder name's longest
    // run of tabs; the collapse keeps every pattern linear on it, and the
    // single-space separators below still read the name.
    const started = performance.now();
    const parsed = parseAudiobookName(`Title\t-\tSub${'\t'.repeat(50_000)}`, WITH_SUBTITLE);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(parsed.title).toBe('Title');
    expect(parsed.subtitle).toBe('Sub');
  });

  it('splits the subtitle only behind the setting', () => {
    expect(parseAudiobookName('Title - Subtitle', PLAIN)).toMatchObject({
      title: 'Title - Subtitle',
      subtitle: null,
    });
    expect(parseAudiobookName('Title - Subtitle', WITH_SUBTITLE)).toMatchObject({
      title: 'Title',
      subtitle: 'Subtitle',
    });
    // A hyphen inside a title stays whatever the setting.
    expect(parseAudiobookName('Watchmen - Before & After', WITH_SUBTITLE)).toMatchObject({
      title: 'Watchmen',
      subtitle: 'Before & After',
    });
  });

  it('takes the tokens off in the order they are written', () => {
    const parsed = parseAudiobookName('[B0015T963C] Vol 3 Title - Sub {Andy Serkis}', {
      subtitleFromFolder: true,
      allowSequence: true,
    });
    expect(parsed).toMatchObject({
      asin: 'B0015T963C',
      sequence: '3',
      title: 'Title',
      subtitle: 'Sub',
      narrators: ['Andy Serkis'],
    });
  });

  it('never yields a titleless book from a dirty folder', () => {
    // The tokens take the whole name; the folder name itself stays the title.
    const parsed = parseAudiobookName('[B0015T963C] {Andy Serkis}', PLAIN);
    expect(parsed.title).toBe('[B0015T963C] {Andy Serkis}');
    expect(parsed.asin).toBe('B0015T963C');
  });

  it('cleans the separators a token leaves behind', () => {
    expect(parseAudiobookName('Book 2 - Title', IN_SERIES)).toMatchObject({ sequence: '2', title: 'Title' });
    expect(parseAudiobookName('[B0015T963C] - Title', PLAIN)).toMatchObject({ asin: 'B0015T963C', title: 'Title' });
    expect(parseAudiobookName('Title - ', PLAIN)).toMatchObject({ title: 'Title' });
  });
});

describe('parseDiscFolderName', () => {
  const DISC_CASES: ReadonlyArray<[string, number]> = [
    ['CD1', 1],
    ['cd 2', 2],
    ['Disc 3', 3],
    ['DISK_4', 4],
    ['disc-10', 10],
  ];
  it.each(DISC_CASES)('reads %s as disc %i', (name, disc) => {
    expect(parseDiscFolderName(name)).toBe(disc);
  });

  it.each(['Bonus', 'CD', 'Part 1', 'CD1 Extra', '01', ''])(
    'reads %s as no disc',
    (name) => {
      expect(parseDiscFolderName(name)).toBeNull();
    },
  );
});

describe('parseTrackNumber', () => {
  const TRACKS: ReadonlyArray<[string, number]> = [
    ['01 - Chapter.mp3', 1],
    ['2Chapter.m4b', 2],
    ['007.mp3', 7],
    ['101.mp3', 101],
    ['12', 12],
  ];
  it.each(TRACKS)('reads %s as track %i', (name, track) => {
    expect(parseTrackNumber(name)).toBe(track);
  });

  it.each(['Chapter 1.mp3', 'A - 01.mp3', '1234.mp3', 'cover.jpg'])(
    'reads %s as no track',
    (name) => {
      expect(parseTrackNumber(name)).toBeNull();
    },
  );
});