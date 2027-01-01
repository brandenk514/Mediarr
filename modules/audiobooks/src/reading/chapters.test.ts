import { describe, expect, it } from 'vitest';
import { mergeAudiobookChapters, type AudiobookFileChapterFacts } from './chapters.js';
import { MAX_CHAPTER_MS } from './metadata-json.js';

/**
 * The chapter rules of #405, in the order the issue names them: OverDrive
 * media markers, then the embedded chapters (offset per file across a
 * multi-file book, the seam entries dropped), then one chapter per file.
 */
function file(overrides: Partial<AudiobookFileChapterFacts> = {}): AudiobookFileChapterFacts {
  return {
    path: 'book/01 - One.mp3',
    durationMs: 60_000,
    embedded: null,
    markers: null,
    tagTitle: null,
    ...overrides,
  };
}

describe('mergeAudiobookChapters', () => {
  it('answers null for no files', () => {
    expect(mergeAudiobookChapters([], 'Book')).toBeNull();
  });

  describe('the OverDrive media markers', () => {
    it('offsets each file\'s markers by the lengths of the files before it', () => {
      const merged = mergeAudiobookChapters(
        [
          file({
            durationMs: 60_000,
            markers: [
              { title: 'Chapter Two', timeMs: 30_000 },
              { title: 'Chapter One', timeMs: 0 },
            ],
          }),
          file({
            path: 'book/02 - Two.mp3',
            durationMs: 60_000,
            markers: [{ title: 'Chapter Three', timeMs: 15_000 }],
          }),
        ],
        'Book',
      );
      // The markers within a file sort by their time; each file's chapters
      // sit behind the lengths of the files before it; a null end is the
      // next chapter's start, and the last one the book's length.
      expect(merged).toEqual({
        source: 'overdrive',
        chapters: [
          { startMs: 0, endMs: 30_000, title: 'Chapter One' },
          { startMs: 30_000, endMs: 75_000, title: 'Chapter Two' },
          { startMs: 75_000, endMs: 120_000, title: 'Chapter Three' },
        ],
      });
    });

    it('ends the last chapter at the book\'s length', () => {
      const merged = mergeAudiobookChapters(
        [file({ durationMs: 50_000, markers: [{ title: 'Only', timeMs: 0 }] })],
        'Book',
      );
      expect(merged?.chapters).toEqual([{ startMs: 0, endMs: 50_000, title: 'Only' }]);
    });

    it('leaves out the weird subchapters OverDrive writes', () => {
      const merged = mergeAudiobookChapters(
        [
          file({
            markers: [
              { title: 'Chapter One', timeMs: 0 },
              { title: 'Chapter One (2)', timeMs: 10_000 },
              { title: 'Chapter One Continued', timeMs: 20_000 },
              { title: 'Chapter Two', timeMs: 30_000 },
            ],
          }),
        ],
        'Book',
      );
      expect(merged?.chapters.map(({ title }) => title)).toEqual(['Chapter One', 'Chapter Two']);
    });

    it('needs every file to carry the markers', () => {
      // One file without markers leaves the book to its embedded chapters.
      const merged = mergeAudiobookChapters(
        [
          file({
            durationMs: 60_000,
            markers: [{ title: 'One', timeMs: 0 }],
            embedded: [{ startMs: 0, endMs: 30_000, title: 'Embedded One' }],
          }),
          file({
            path: 'book/02 - Two.mp3',
            durationMs: 45_000,
            markers: null,
            embedded: [{ startMs: 0, endMs: 45_000, title: 'Embedded Two' }],
          }),
        ],
        'Book',
      );
      expect(merged).toEqual({
        source: 'embedded',
        chapters: [
          { startMs: 0, endMs: 30_000, title: 'Embedded One' },
          { startMs: 60_000, endMs: 105_000, title: 'Embedded Two' },
        ],
      });
    });

    it('lets a file whose markers are all weird leave the book to the next source', () => {
      const merged = mergeAudiobookChapters(
        [
          file({
            markers: [{ title: 'Part (2)', timeMs: 0 }],
            embedded: [{ startMs: 0, endMs: 30_000, title: 'One' }],
          }),
          file({ path: 'book/02 - Two.mp3', markers: [], embedded: null }),
        ],
        'Book',
      );
      // The first file's markers leave no chapter and the second carries
      // no table of its own, so the book keeps the embedded chapters
      // around them — and the second file takes one chapter of its own,
      // titled by its file name (#405 review).
      expect(merged).toMatchObject({
        source: 'embedded',
        chapters: [
          { startMs: 0, endMs: 30_000, title: 'One' },
          { startMs: 60_000, endMs: 120_000, title: '02 - Two' },
        ],
      });
    });

    it('sorts a file\'s markers by their time', () => {
      const merged = mergeAudiobookChapters(
        [file({ markers: [{ title: 'Later', timeMs: 20_000 }, { title: 'Earlier', timeMs: 0 }] })],
        'Book',
      );
      expect(merged?.chapters.map(({ title }) => title)).toEqual(['Earlier', 'Later']);
    });
  });

  describe('the embedded chapters', () => {
    it('takes a single file\'s table as the book\'s', () => {
      const merged = mergeAudiobookChapters(
        [
          file({
            embedded: [
              { startMs: 0, endMs: 30_000, title: 'One' },
              { startMs: 30_000, endMs: 60_000, title: 'Two' },
            ],
          }),
        ],
        'Book',
      );
      expect(merged).toEqual({
        source: 'embedded',
        chapters: [
          { startMs: 0, endMs: 30_000, title: 'One' },
          { startMs: 30_000, endMs: 60_000, title: 'Two' },
        ],
      });
    });

    it('takes the first file\'s table when every file carries the same one', () => {
      // Multi-file books embed the whole book's table in every part; the
      // first file's is the book's, not each file's offset in turn — when
      // the table runs past the first file's end, which is what tells a
      // whole-book copy from a part's own table (#405 review).
      const table = [
        { startMs: 0, endMs: 30_000, title: 'One' },
        { startMs: 30_000, endMs: 60_000, title: 'Two' },
      ];
      const merged = mergeAudiobookChapters(
        [
          file({ durationMs: 45_000, embedded: table.map((chapter) => ({ ...chapter })) }),
          file({ path: 'book/02 - Two.mp3', embedded: table.map((chapter) => ({ ...chapter })) }),
        ],
        'Book',
      );
      expect(merged).toEqual({ source: 'embedded', chapters: table });
    });

    it('offsets the table every file repeats when it fits inside the first file (#405 review)', () => {
      // Three 3-second files each carrying one 0–3s chapter are three
      // chapters, not one: a table that does not run past the first
      // file's end is every part's own, and offsets across the book.
      const table = [{ startMs: 0, endMs: 3_000, title: 'Chapter' }];
      const merged = mergeAudiobookChapters(
        [
          file({ path: 'book/01.mp3', durationMs: 3_000, embedded: table.map((chapter) => ({ ...chapter })) }),
          file({ path: 'book/02.mp3', durationMs: 3_000, embedded: table.map((chapter) => ({ ...chapter })) }),
          file({ path: 'book/03.mp3', durationMs: 3_000, embedded: table.map((chapter) => ({ ...chapter })) }),
        ],
        'Book',
      );
      expect(merged).toEqual({
        source: 'embedded',
        chapters: [
          { startMs: 0, endMs: 3_000, title: 'Chapter' },
          { startMs: 3_000, endMs: 6_000, title: 'Chapter' },
          { startMs: 6_000, endMs: 9_000, title: 'Chapter' },
        ],
      });
    });

    it('offsets each file\'s own table across the book, and drops the seam entries', () => {
      const merged = mergeAudiobookChapters(
        [
          file({
            durationMs: 60_000,
            embedded: [
              { startMs: 0, endMs: 30_000, title: 'One' },
              { startMs: 30_000, endMs: 60_000, title: 'Two' },
              // The seam: the previous file's last chapter repeated at
              // near-zero length (#3361).
              { startMs: 60_000, endMs: 60_050, title: 'Two' },
            ],
          }),
          file({
            path: 'book/02 - Two.mp3',
            durationMs: 45_000,
            embedded: [
              { startMs: 0, endMs: 20_000, title: 'Three' },
              { startMs: 20_000, endMs: 45_000, title: 'Four' },
            ],
          }),
        ],
        'Book',
      );
      expect(merged).toEqual({
        source: 'embedded',
        chapters: [
          { startMs: 0, endMs: 30_000, title: 'One' },
          { startMs: 30_000, endMs: 60_000, title: 'Two' },
          { startMs: 60_000, endMs: 80_000, title: 'Three' },
          { startMs: 80_000, endMs: 105_000, title: 'Four' },
        ],
      });
    });

    it('sits the chapters of a file whose length is unknown out', () => {
      // A file the reader did not read adds no offset and no chapters;
      // its neighbours' times stay where its own length would put them.
      const merged = mergeAudiobookChapters(
        [
          file({
            durationMs: 60_000,
            embedded: [{ startMs: 0, endMs: 60_000, title: 'One' }],
          }),
          file({
            path: 'book/02 - Two.mp3',
            durationMs: null,
            embedded: [{ startMs: 0, endMs: 30_000, title: 'Unknown' }],
          }),
          file({
            path: 'book/03 - Three.mp3',
            durationMs: 30_000,
            embedded: [{ startMs: 0, endMs: 30_000, title: 'Three' }],
          }),
        ],
        'Book',
      );
      expect(merged?.chapters).toEqual([
        { startMs: 0, endMs: 60_000, title: 'One' },
        { startMs: 60_000, endMs: 90_000, title: 'Three' },
      ]);
      // The book's length is the known files' total: the unknown file adds
      // no offset, and the next scan that reads it corrects the times.
      expect(merged?.chapters.at(-1)?.endMs).toBe(90_000);
    });

    it('fills a missing end from the next chapter, and clamps one behind its start', () => {
      const merged = mergeAudiobookChapters(
        [
          file({
            embedded: [
              { startMs: 0, endMs: null, title: 'One' },
              { startMs: 20_000, endMs: null, title: 'Two' },
              { startMs: 40_000, endMs: 30_000, title: 'Damaged' },
            ],
          }),
        ],
        'Book',
      );
      expect(merged?.chapters).toEqual([
        { startMs: 0, endMs: 20_000, title: 'One' },
        { startMs: 20_000, endMs: 40_000, title: 'Two' },
        { startMs: 40_000, endMs: 40_000, title: 'Damaged' },
      ]);
    });

    it('uses the embedded chapters when any file carries them (#405 review)', () => {
      // The first file's absence used to throw every other file's table
      // away: the files that carry a table offset it across the book, and
      // the file that carries none takes one chapter of its own, titled
      // the way the per-file chapters are titled.
      const merged = mergeAudiobookChapters(
        [
          file({ embedded: null }),
          file({
            path: 'book/02 - Two.mp3',
            embedded: [{ startMs: 0, endMs: 1000, title: 'Two' }],
          }),
        ],
        'Book',
      );
      expect(merged).toMatchObject({
        source: 'embedded',
        chapters: [
          { startMs: 0, endMs: 60_000, title: '01 - One' },
          { startMs: 60_000, endMs: 61_000, title: 'Two' },
        ],
      });
    });

    it('titles a file without a table by its own title tags when they stand apart (#405 review)', () => {
      const tagged = mergeAudiobookChapters(
        [
          file({ embedded: [{ startMs: 0, endMs: 30_000, title: 'One' }] }),
          file({ path: 'book/b.mp3', durationMs: 30_000, tagTitle: 'The End' }),
        ],
        'Book',
      );
      expect(tagged).toMatchObject({
        source: 'embedded',
        chapters: [
          { startMs: 0, endMs: 30_000, title: 'One' },
          { startMs: 60_000, endMs: 90_000, title: 'The End' },
        ],
      });
      // A tag that is the book's is no chapter title: the file's name is.
      const bookTitle = mergeAudiobookChapters(
        [
          file({ embedded: [{ startMs: 0, endMs: 30_000, title: 'One' }] }),
          file({ path: 'book/b.mp3', durationMs: 30_000, tagTitle: 'Book' }),
        ],
        'Book',
      );
      expect(bookTitle?.chapters.at(-1)?.title).toBe('b');
    });
  });

  describe('one chapter per file', () => {
    it('makes one chapter per file when the files carry no chapters', () => {
      const merged = mergeAudiobookChapters(
        [
          file({ path: 'book/01 - One.mp3', durationMs: 60_000 }),
          file({ path: 'book/02 - Two.mp3', durationMs: 30_000 }),
        ],
        'Book',
      );
      expect(merged).toEqual({
        source: 'file',
        chapters: [
          { startMs: 0, endMs: 60_000, title: '01 - One' },
          { startMs: 60_000, endMs: 90_000, title: '02 - Two' },
        ],
      });
    });

    it('answers null for a single file without chapters: the book is one chapter', () => {
      expect(mergeAudiobookChapters([file({ durationMs: 60_000 })], 'Book')).toBeNull();
    });

    it('titles the chapters by the files\' title tags when every one carries a different one', () => {
      const merged = mergeAudiobookChapters(
        [
          file({ path: 'book/a.mp3', tagTitle: 'The Beginning' }),
          file({ path: 'book/b.mp3', tagTitle: 'The End' }),
        ],
        'Book',
      );
      expect(merged?.chapters.map(({ title }) => title)).toEqual(['The Beginning', 'The End']);
    });

    it('falls back on the file names when a tag repeats, is empty, or is the book\'s', () => {
      const repeat = mergeAudiobookChapters(
        [file({ path: 'book/a.mp3', tagTitle: 'Same' }), file({ path: 'book/b.mp3', tagTitle: 'Same' })],
        'Book',
      );
      expect(repeat?.chapters.map(({ title }) => title)).toEqual(['a', 'b']);
      const bookTitle = mergeAudiobookChapters(
        [file({ path: 'book/a.mp3', tagTitle: 'Book' }), file({ path: 'book/b.mp3', tagTitle: 'B' })],
        'Book',
      );
      expect(bookTitle?.chapters.map(({ title }) => title)).toEqual(['a', 'b']);
      const empty = mergeAudiobookChapters(
        [file({ path: 'book/a.mp3', tagTitle: '' }), file({ path: 'book/b.mp3', tagTitle: 'B' })],
        'Book',
      );
      expect(empty?.chapters.map(({ title }) => title)).toEqual(['a', 'b']);
    });

    it('sits a file whose length is unknown out, and answers null when all are unknown', () => {
      const some = mergeAudiobookChapters(
        [
          file({ path: 'book/a.mp3', durationMs: null }),
          file({ path: 'book/b.mp3', durationMs: 30_000 }),
        ],
        'Book',
      );
      expect(some?.chapters).toEqual([{ startMs: 0, endMs: 30_000, title: 'b' }]);
      expect(mergeAudiobookChapters([file({ durationMs: null }), file({ durationMs: null })], 'Book')).toBeNull();
    });
  });

  it('lets the markers outrank the embedded chapters, and those outrank the per-file ones', () => {
    const facts = [
      file({
        markers: [{ title: 'Marked', timeMs: 0 }],
        embedded: [{ startMs: 0, endMs: 30_000, title: 'Embedded' }],
        tagTitle: 'Tagged',
      }),
    ];
    expect(mergeAudiobookChapters(facts, 'Book')?.source).toBe('overdrive');
    expect(
      mergeAudiobookChapters(
        [{ ...facts[0]!, markers: null }],
        'Book',
      )?.source,
    ).toBe('embedded');
    // One file with neither markers nor embedded chapters is a book of
    // one chapter, and carries no chapter rows.
    expect(
      mergeAudiobookChapters([{ ...facts[0]!, markers: null, embedded: null }], 'Book'),
    ).toBeNull();
  });

  it('caps the times a sum of file lengths runs past the columns (#405 review)', () => {
    // Two files that each run near twenty-four days sum past what an
    // integer column holds — the store answered 22003 — so the times
    // keep the cap, and the chapter structure stands (#405 review).
    const perFile = mergeAudiobookChapters(
      [
        file({ durationMs: MAX_CHAPTER_MS }),
        file({ path: 'book/02 - Two.mp3', durationMs: MAX_CHAPTER_MS }),
      ],
      'Book',
    );
    expect(perFile?.chapters).toEqual([
      { startMs: 0, endMs: MAX_CHAPTER_MS, title: '01 - One' },
      { startMs: MAX_CHAPTER_MS, endMs: MAX_CHAPTER_MS, title: '02 - Two' },
    ]);

    const overdrive = mergeAudiobookChapters(
      [
        file({ durationMs: MAX_CHAPTER_MS, markers: [{ title: 'Only', timeMs: 0 }] }),
        file({
          path: 'book/02 - Two.mp3',
          durationMs: MAX_CHAPTER_MS,
          markers: [{ title: 'Two', timeMs: 0 }],
        }),
      ],
      'Book',
    );
    expect(overdrive?.chapters).toEqual([
      { startMs: 0, endMs: MAX_CHAPTER_MS, title: 'Only' },
      { startMs: MAX_CHAPTER_MS, endMs: MAX_CHAPTER_MS, title: 'Two' },
    ]);
  });
});