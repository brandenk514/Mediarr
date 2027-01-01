import { describe, expect, it } from 'vitest';
import type { MatchedModule } from '@mediarr/shared';
import { matchPaths, normalizePath, serverFolders } from './paths.js';

/** `root|relative path` for each file; its id is the whole path. */
const file = (text: string) => {
  const [root, path] = text.split('|') as [string, string];
  return { id: `${root}/${path}`, root, path };
};
const match = (module: MatchedModule, olds: string[], files: string[], known: string[] = []) => {
  const { files: found, mappings } = matchPaths(
    module,
    olds.map((path) => ({ id: path, path })),
    files.map(file),
    known.map((path) => ({ id: path, path })),
  );
  return { found: Object.fromEntries(found), mappings };
};

describe('matchPaths', () => {
  it('takes the file with the same path', () => {
    expect(match('movies', ['/m/Heat/Heat.mkv'], ['/m|Heat/Heat.mkv']).found).toEqual({
      '/m/Heat/Heat.mkv': '/m/Heat/Heat.mkv',
    });
  });

  it('replaces the start of the path, and says which one', () => {
    const { found, mappings } = match(
      'tv',
      ['/data/tv/Lost/S1/1.mkv', '/data/tv/Lost/S1/2.mkv', '/data/anime/Akira/1.mkv'],
      ['/media/tv|Lost/S1/1.mkv', '/media/tv|Lost/S1/2.mkv', '/media/anime|Akira/1.mkv'],
    );
    expect(found).toEqual({
      '/data/tv/Lost/S1/1.mkv': '/media/tv/Lost/S1/1.mkv',
      '/data/tv/Lost/S1/2.mkv': '/media/tv/Lost/S1/2.mkv',
      '/data/anime/Akira/1.mkv': '/media/anime/Akira/1.mkv',
    });
    expect(mappings).toEqual([
      { from: '/data/tv', to: '/media/tv', files: 2 },
      { from: '/data/anime', to: '/media/anime', files: 1 },
    ]);
  });

  it('finds a folder that is deeper or higher on the server', () => {
    expect(
      match('movies', ['/data/kids/Up/Up.mkv'], ['/media|kids/Up/Up.mkv']).mappings,
    ).toEqual([{ from: '/data', to: '/media', files: 1 }]);
  });

  it('knows the paths of a server on Windows, and accents written in two ways', () => {
    expect(
      match('movies', ['D:\\Movies\\Ame\u0301lie\\a.mkv'], ['/m|Am\u00e9lie/a.mkv']).found,
    ).toEqual({ 'D:\\Movies\\Ame\u0301lie\\a.mkv': '/m/Am\u00e9lie/a.mkv' });
    expect(normalizePath('/movies/AC\\DC.mkv')).toBe('/movies/AC\\DC.mkv');
  });

  it('never takes the same season and episode of another series for it', () => {
    expect(
      match('tv', ['/data/tv/Lost/Season 01/S01E01.mkv'], ['/tv|Fargo/Season 01/S01E01.mkv']).found,
    ).toEqual({});
  });

  it('gives a file to nobody when several paths end like it', () => {
    // The media folder is one series here, which the server has not.
    expect(
      match(
        'tv',
        ['/data/tv/Lost/Season 01/S01E01.mkv', '/data/tv/Dark/Season 01/S01E01.mkv'],
        ['/tv/Fargo|Season 01/S01E01.mkv'],
      ).found,
    ).toEqual({});
  });

  it('prefers the start that most files have', () => {
    const { found } = match(
      'tv',
      ['/a/Lost/1.mkv', '/a/Lost/2.mkv', '/b/Lost/1.mkv'],
      ['/tv|Lost/1.mkv', '/tv|Lost/2.mkv'],
    );
    expect(Object.keys(found)).toEqual(['/a/Lost/1.mkv', '/a/Lost/2.mkv']);
  });

  it('takes the folder with the same name when two hold the same paths', () => {
    const files = ['/media/movies|A/a.mkv', '/media/movies-4k|A/a.mkv'];
    expect(match('movies', ['/data/movies-4k/A/a.mkv'], files).found).toEqual({
      '/data/movies-4k/A/a.mkv': '/media/movies-4k/A/a.mkv',
    });
    expect(match('movies', ['/data/movies/A/a.mkv', '/data/movies-4k/A/a.mkv'], files).found).toEqual({
      '/data/movies/A/a.mkv': '/media/movies/A/a.mkv',
      '/data/movies-4k/A/a.mkv': '/media/movies-4k/A/a.mkv',
    });
    // Nothing says which of the two is meant.
    expect(match('movies', ['/data/films/A/a.mkv'], files).found).toEqual({});
  });

  it('finds each copy when two media folders share a folder of the server', () => {
    const { found } = match(
      'movies',
      ['/data/A/a.mkv', '/data/B/b.mkv', '/data/C/c.mkv'],
      ['/one|A/a.mkv', '/one|B/b.mkv', '/two|C/c.mkv'],
    );
    expect(Object.values(found)).toEqual(['/one/A/a.mkv', '/one/B/b.mkv', '/two/C/c.mkv']);
  });

  it('goes by the bare name only for movies and books, and if it is the only one', () => {
    expect(match('movies', ['/data/Heat.mkv'], ['/m|Heat.mkv']).found).not.toEqual({});
    expect(match('music', ['/data/A/B/01.flac'], ['/m|01.flac']).found).toEqual({});
    expect(
      match('movies', ['/data/A/movie.mkv', '/data/B/movie.mkv'], ['/m|movie.mkv']).found,
    ).toEqual({});
    // Other files show that the folder is the same one.
    expect(
      match('music', ['/data/01.flac', '/data/A/01.flac'], ['/m|01.flac', '/m|A/01.flac']).found,
    ).toHaveProperty('/data/01.flac');
    expect(
      match('music', ['/data/01.flac'], ['/m|01.flac', '/m|A/01.flac'], ['/data/A/01.flac']).found,
    ).toHaveProperty('/data/01.flac');
  });
});

describe('serverFolders', () => {
  const libraries = new Map([['movies', ['/data/movies', '/data/movies/kids', '/data/old']]]);
  const at = (path: string, foundIn: string | null, libraryId: string | null = 'movies') => ({
    path,
    foundIn,
    libraryId,
  });

  it('counts what was found in each folder of the server', () => {
    expect(
      serverFolders(
        [
          at('/data/movies/Heat/a.mkv', '/m'),
          at('/data/movies/Up/a.mkv', null),
          at('/data/movies/kids/Up/a.mkv', '/kids'),
          at('/data/old/Big/a.mkv', null),
        ],
        libraries,
      ),
    ).toEqual([
      { path: '/data/movies', files: 2, found: 1, mediaFolder: '/m' },
      { path: '/data/movies/kids', files: 1, found: 1, mediaFolder: '/kids' },
      { path: '/data/old', files: 1, found: 0, mediaFolder: null },
    ]);
  });

  it('works a folder out that the server does not tell', () => {
    expect(
      serverFolders([at('/x/tv/A/1.mkv', null, null), at('/x/tv/B/1.mkv', null, null)], libraries),
    ).toEqual([{ path: '/x/tv', files: 2, found: 0, mediaFolder: null }]);
  });
});
