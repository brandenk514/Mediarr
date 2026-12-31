import { describe, expect, it } from 'vitest';
import { toEntries, type UnmatchedFileRow } from './entries.js';

const file = (
  module: UnmatchedFileRow['module'],
  path: string,
  reason: UnmatchedFileRow['reason'] = 'no_clear_match',
): UnmatchedFileRow => ({
  ...{ id: path, rootFolderId: 'root', rootPath: `/media/${module}`, module, path, reason },
});

const brief = (rows: UnmatchedFileRow[]) =>
  toEntries(rows).map(({ name, path, fileIds }) => [name, path, fileIds.length]);

describe('toEntries', () => {
  it('shows a series folder once, with its first file names', () => {
    const rows = [1, 2, 3, 4].map((n) => file('tv', `Harbor Lights/Season 1/S01E0${n}.mkv`));
    expect(toEntries(rows)).toEqual([
      {
        module: 'tv',
        fileIds: rows.map(({ id }) => id),
        name: 'Harbor Lights',
        path: '/media/tv/Harbor Lights',
        fileNames: ['S01E01.mkv', 'S01E02.mkv', 'S01E03.mkv'],
        reason: 'no_clear_match',
      },
    ]);
  });

  it('keeps files apart whose episode is not certain, and loose ones by series', () => {
    expect(
      brief([
        file('tv', 'Space Patrol/Space Patrol 1157.mkv', 'no_episode_number'),
        file('tv', 'Space Patrol/Space Patrol 1158.mkv', 'no_episode_number'),
        file('tv', 'Kids/Bluey S01E01.mkv'),
        file('tv', 'Kids/Bluey S01E02.mkv'),
        file('tv', 'Kids/Pingu S01E02.mkv'),
        file('tv', 'capture_0412.mkv'),
      ]),
    ).toEqual([
      ['Space Patrol 1157.mkv', '/media/tv/Space Patrol', 1],
      ['Space Patrol 1158.mkv', '/media/tv/Space Patrol', 1],
      ['Bluey', '/media/tv/Kids', 2],
      ['Pingu S01E02.mkv', '/media/tv/Kids', 1],
      ['capture_0412.mkv', '/media/tv', 1],
    ]);
  });

  it('shows an album with its discs once, a disc of a movie once, and other files one by one', () => {
    expect(
      brief([
        file('music', 'Artist/Album/Disc 1/01.mp3'),
        file('music', 'Artist/Album/Disc 2/01.mp3'),
        file('music', 'loose.mp3'),
        file('movies', 'Old Film/VIDEO_TS/VTS_01_1.VOB'),
        file('movies', 'Old Film/VIDEO_TS/VTS_01_2.VOB'),
        file('movies', 'Films/a.mkv'),
        file('movies', 'Films/b.mkv'),
        file('books', 'Author/Book.epub'),
      ]),
    ).toEqual([
      ['Album', '/media/music/Artist/Album', 2],
      ['loose.mp3', '/media/music', 1],
      ['Old Film', '/media/movies/Old Film', 2],
      ['a.mkv', '/media/movies/Films', 1],
      ['b.mkv', '/media/movies/Films', 1],
      ['Book.epub', '/media/books/Author', 1],
    ]);
  });
});
