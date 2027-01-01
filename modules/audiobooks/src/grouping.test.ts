import { describe, expect, it } from 'vitest';
import { groupAudiobookFiles, parseAudiobookPathNumbers } from './grouping.js';
import type { AudiobookGroup, AudiobookGroupOptions } from './grouping.js';

/**
 * The grouping rules of #404: one folder is one book, the folders below
 * it are its discs, the folders above it are its author and series, and a
 * single audio file in the root folder is a book of its own. The naming
 * tokens themselves are tested in folder-name.test.ts; here they run
 * through the folder tree.
 */
const PLAIN: AudiobookGroupOptions = { subtitleFromFolder: false };
const WITH_SUBTITLE: AudiobookGroupOptions = { subtitleFromFolder: true };

function one(paths: readonly string[], options: AudiobookGroupOptions = PLAIN): AudiobookGroup {
  const groups = groupAudiobookFiles(paths, options);
  expect(groups).toHaveLength(1);
  return groups[0]!;
}

describe('groupAudiobookFiles', () => {
  it('groups nothing from no files', () => {
    expect(groupAudiobookFiles([], PLAIN)).toEqual([]);
  });

  it('groups one folder into one book, with its cover and sidecars', () => {
    const book = one([
      'The Hobbit/cover.jpg',
      'The Hobbit/01 - A.mp3',
      'The Hobbit/02 - B.mp3',
      'The Hobbit/metadata.nfo',
      'The Hobbit/notes.txt',
    ]);
    expect(book).toMatchObject({
      folder: 'The Hobbit',
      looseFile: null,
      title: 'The Hobbit',
      subtitle: null,
      asin: null,
      year: null,
      sequence: null,
      authors: [],
      narrators: [],
      series: null,
    });
    // The audio plays first, in track order; the files that do not play
    // follow, without a disc, track or play order.
    expect(book.files).toEqual([
      { path: 'The Hobbit/01 - A.mp3', role: 'audio', discNumber: null, trackNumber: 1, playOrder: 1 },
      { path: 'The Hobbit/02 - B.mp3', role: 'audio', discNumber: null, trackNumber: 2, playOrder: 2 },
      { path: 'The Hobbit/cover.jpg', role: 'cover', discNumber: null, trackNumber: null, playOrder: null },
      { path: 'The Hobbit/metadata.nfo', role: 'metadata', discNumber: null, trackNumber: null, playOrder: null },
      { path: 'The Hobbit/notes.txt', role: 'metadata', discNumber: null, trackNumber: null, playOrder: null },
    ]);
  });

  it('reads the disc folders of a multi-disc set, and the play order across them', () => {
    const book = one([
      'Good Omens/CD1/02 - B.mp3',
      'Good Omens/Disc 2/01 - C.mp3',
      'Good Omens/CD1/01 - A.mp3',
    ]);
    expect(book.title).toBe('Good Omens');
    expect(book.files).toEqual([
      { path: 'Good Omens/CD1/01 - A.mp3', role: 'audio', discNumber: 1, trackNumber: 1, playOrder: 1 },
      { path: 'Good Omens/CD1/02 - B.mp3', role: 'audio', discNumber: 1, trackNumber: 2, playOrder: 2 },
      { path: 'Good Omens/Disc 2/01 - C.mp3', role: 'audio', discNumber: 2, trackNumber: 1, playOrder: 3 },
    ]);
  });

  it('keeps the disc of a folder that names none, inside a disc folder', () => {
    const book = one(['Book/CD1/01 - A.mp3', 'Book/CD1/Bonus/interview.mp3']);
    expect(book.files).toEqual([
      { path: 'Book/CD1/01 - A.mp3', role: 'audio', discNumber: 1, trackNumber: 1, playOrder: 1 },
      // The file plays after the numbered track, on the same disc.
      { path: 'Book/CD1/Bonus/interview.mp3', role: 'audio', discNumber: 1, trackNumber: null, playOrder: 2 },
    ]);
  });

  it('takes a single audio file in the root folder as a book of its own', () => {
    const book = one(['1984.mp3']);
    expect(book).toMatchObject({
      folder: '',
      looseFile: '1984.mp3',
      title: '1984',
      subtitle: null,
      asin: null,
      year: null,
      sequence: null,
      authors: [],
      narrators: [],
      series: null,
    });
    expect(book.files).toEqual([
      { path: '1984.mp3', role: 'audio', discNumber: null, trackNumber: null, playOrder: 1 },
    ]);
    // The naming tokens run through a loose file's stem too.
    const named = one(['The Hobbit [B0015T963C] {Andy Serkis}.m4b']);
    expect(named).toMatchObject({ title: 'The Hobbit', asin: 'B0015T963C', narrators: ['Andy Serkis'] });
    // Behind the setting, the stem's dash splits a subtitle.
    const subtitled = one(['Title - Subtitle.mp3'], WITH_SUBTITLE);
    expect(subtitled).toMatchObject({ title: 'Title', subtitle: 'Subtitle' });
  });

  it('leaves the files beside a loose book out of any book', () => {
    expect(groupAudiobookFiles(['cover.jpg', 'notes.txt', 'Book/01.mp3'], PLAIN)).toHaveLength(1);
    expect(groupAudiobookFiles(['cover.jpg', 'notes.txt'], PLAIN)).toEqual([]);
  });

  it('reads author and series from the folders above the book', () => {
    const book = one(['Terry Pratchett/Discworld/Vol 3 Going Postal/01.mp3']);
    expect(book).toMatchObject({
      title: 'Going Postal',
      sequence: '3',
      authors: ['Terry Pratchett'],
      narrators: [],
      series: 'Discworld',
    });
  });

  it('keeps a number without a separator as part of the title (#404)', () => {
    // "101 Dalmatians" is a title that starts with a number (#404); at
    // depth two, Disney is the author folder.
    const depth2 = one(['Disney/101 Dalmatians/01.mp3']);
    expect(depth2).toMatchObject({
      authors: ['Disney'],
      series: null,
      title: '101 Dalmatians',
      sequence: null,
    });
    // In a series folder the number is no series position either: a bare
    // number without its separator stays part of the title.
    const depth3 = one(['Disney/Fairy Tales/101 Dalmatians/01.mp3']);
    expect(depth3).toMatchObject({
      series: 'Fairy Tales',
      title: '101 Dalmatians',
      sequence: null,
    });
  });

  it('keeps the credit order of an author folder (#404 review)', () => {
    const book = one(['Terry Pratchett & Neil Gaiman/Good Omens/01.mp3']);
    expect(book.authors).toEqual(['Terry Pratchett', 'Neil Gaiman']);
    const swapped = one(['Neil Gaiman & Terry Pratchett/Good Omens/01.mp3']);
    expect(swapped.authors).toEqual(['Neil Gaiman', 'Terry Pratchett']);
  });

  it('reads the narrator from the book folder', () => {
    const book = one(['The Hobbit {Andy Serkis}/01.mp3']);
    expect(book).toMatchObject({ title: 'The Hobbit', narrators: ['Andy Serkis'] });
  });

  it('reads the year from the book folder', () => {
    const book = one(['1980 - Title/01.mp3']);
    expect(book).toMatchObject({ year: 1980, title: 'Title' });
  });

  it('keeps two folders carrying the same ASIN as two books (#404 review)', () => {
    // MP3 and M4B editions of one title: the ASIN no longer tells books
    // apart (#404 review), so the grouping keeps both — the store writes
    // both, which migration 0050 lets it do.
    const groups = groupAudiobookFiles(
      ['Edition B [B0015T963C]/01.mp3', 'Edition A [B0015T963C]/01.mp3'],
      PLAIN,
    );
    expect(groups).toHaveLength(2);
    expect(groups.map(({ folder, title, asin }) => ({ folder, title, asin }))).toEqual([
      { folder: 'Edition A [B0015T963C]', title: 'Edition A', asin: 'B0015T963C' },
      { folder: 'Edition B [B0015T963C]', title: 'Edition B', asin: 'B0015T963C' },
    ]);
  });

  it('takes the two folders above the book as author and series, however deep the tree', () => {
    const book = one(['Collection/Terry Pratchett/Discworld/Going Postal/01.mp3']);
    expect(book).toMatchObject({ authors: ['Terry Pratchett'], series: 'Discworld', title: 'Going Postal' });
  });

  it('splits the subtitle only behind the setting', () => {
    expect(one(['Watchmen - Before & After/01.mp3'])).toMatchObject({
      title: 'Watchmen - Before & After',
      subtitle: null,
    });
    expect(one(['Watchmen - Before & After/01.mp3'], WITH_SUBTITLE)).toMatchObject({
      title: 'Watchmen',
      subtitle: 'Before & After',
    });
  });

  it('leaves a folder with no audio files ungrouped', () => {
    const groups = groupAudiobookFiles(['Not A Book/cover.jpg', 'Not A Book/info.nfo', 'Real Book/01.mp3'], PLAIN);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.folder).toBe('Real Book');
  });

  it('ignores files whose extension names no role', () => {
    const book = one(['Book/01.mp3', 'Book/data.bak', 'Book/file']);
    expect(book.files).toHaveLength(1);
  });

  it('stops the walk at the first folder holding audio files', () => {
    // The publisher folder holds audio itself, so it is the book; the
    // folders below it ride along as parts of it, on no disc.
    const book = one(['Publisher/Loose.mp3', 'Publisher/Series/Book/01.mp3']);
    expect(book.folder).toBe('Publisher');
    expect(book.files.map(({ path, playOrder }) => ({ path, playOrder }))).toEqual([
      // The numbered track plays first, however deep it sits.
      { path: 'Publisher/Series/Book/01.mp3', playOrder: 1 },
      { path: 'Publisher/Loose.mp3', playOrder: 2 },
    ]);
  });

  it('takes a folder whose audio sits in disc folders as a book of those discs', () => {
    // "Good Omens" holds no audio itself; its audio sits in CD1 and
    // Disc 2, so it is the book and those folders are its discs.
    const book = one(['Good Omens/CD1/01 - A.mp3', 'Good Omens/Disc 2/01 - B.mp3']);
    expect(book.folder).toBe('Good Omens');
    expect(book.files.map(({ path, discNumber, playOrder }) => ({ path, discNumber, playOrder }))).toEqual([
      { path: 'Good Omens/CD1/01 - A.mp3', discNumber: 1, playOrder: 1 },
      { path: 'Good Omens/Disc 2/01 - B.mp3', discNumber: 2, playOrder: 2 },
    ]);
    // A folder below with no audio names nothing and disqualifies no
    // disc; one below that holds audio but names no disc breaks the
    // shelf, and the walk goes down to it.
    const withExtras = one(['Shelf/CD1/01.mp3', 'Shelf/extras/cover.jpg']);
    expect(withExtras.folder).toBe('Shelf');
    const mixed = groupAudiobookFiles(['Shelf/CD1/01.mp3', 'Shelf/Other/01.mp3'], PLAIN);
    expect(mixed.map(({ folder }) => folder)).toEqual(['Shelf/CD1', 'Shelf/Other']);
  });

  it('orders the groups the same whatever order the files come in', () => {
    const paths = [
      'Zeta/01.mp3',
      'Alpha/01.mp3',
      'Mid/01.mp3',
    ];
    const forward = groupAudiobookFiles(paths, PLAIN).map(({ folder }) => folder);
    const backward = groupAudiobookFiles([...paths].reverse(), PLAIN).map(({ folder }) => folder);
    expect(forward).toEqual(['Alpha', 'Mid', 'Zeta']);
    expect(backward).toEqual(forward);
  });

  it('orders files with the same leading number by their path, whatever order they come in (#404 review)', () => {
    // "1-01" and "1-02" carry the same leading number: the sort must not
    // return 0 for them and keep the database's order — a reversed input
    // would play the book backwards (#404 review).
    const paths = ['Book/1-01.mp3', 'Book/1-02.mp3'];
    const forward = one(paths).files.map(({ path }) => path);
    const backward = one([...paths].reverse()).files.map(({ path }) => path);
    expect(forward).toEqual(['Book/1-01.mp3', 'Book/1-02.mp3']);
    expect(backward).toEqual(forward);
  });

  it('orders chapters by their numbers, as numbers (#404 review)', () => {
    // "Chapter 2" plays before "Chapter 10": the numbers compare as
    // numbers, not as text.
    const book = one([
      'Author/Series/Book/Chapter 10.mp3',
      'Author/Series/Book/Chapter 2.mp3',
      'Author/Series/Book/Chapter 1.mp3',
    ]);
    expect(book.files.map(({ path }) => path)).toEqual([
      'Author/Series/Book/Chapter 1.mp3',
      'Author/Series/Book/Chapter 2.mp3',
      'Author/Series/Book/Chapter 10.mp3',
    ]);
  });

  it('orders by every number in the name, not just the first (#404 review)', () => {
    // "Book 1 Chapter 10" and "1-10" carry their first number already:
    // the whole path compares with its numbers as numbers, so the later
    // numbers decide too (#404 review).
    const chapters = one([
      'Author/Series/Book/Book 1 Chapter 10.mp3',
      'Author/Series/Book/Book 1 Chapter 2.mp3',
    ]);
    expect(chapters.files.map(({ path }) => path)).toEqual([
      'Author/Series/Book/Book 1 Chapter 2.mp3',
      'Author/Series/Book/Book 1 Chapter 10.mp3',
    ]);
    const tracks = one(['Book/1-10.mp3', 'Book/1-3.mp3']);
    expect(tracks.files.map(({ path }) => path)).toEqual(['Book/1-3.mp3', 'Book/1-10.mp3']);
  });
});

describe('parseAudiobookPathNumbers', () => {
  it('reads the disc and track a file path names (#405 review)', () => {
    expect(parseAudiobookPathNumbers('Author/Title/CD2/05 - Five.mp3')).toEqual({
      discNumber: 2,
      trackNumber: 5,
    });
    expect(parseAudiobookPathNumbers('Author/Title/Disc 1/01 - One.mp3')).toEqual({
      discNumber: 1,
      trackNumber: 1,
    });
    expect(parseAudiobookPathNumbers('Author/Title/01 - One.mp3')).toEqual({
      discNumber: null,
      trackNumber: 1,
    });
    // The nearest disc folder above wins, and a folder that names none
    // keeps the disc the folder above it had — the walk the grouping's
    // collectFiles applies.
    expect(parseAudiobookPathNumbers('Author/Title/Disc 1/extra/01 - One.mp3')).toEqual({
      discNumber: 1,
      trackNumber: 1,
    });
    // A file directly in the root folder is the book's title, not a
    // track (#404): its name carries no track number.
    expect(parseAudiobookPathNumbers('101 Dalmatians.mp3')).toEqual({
      discNumber: null,
      trackNumber: null,
    });
  });
});