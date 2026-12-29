import { describe, expect, it, vi } from 'vitest';
import { MediaFileError, type MediaFileAccess, type OpenMediaFile } from '../media-files/access.js';
import { createNfoReader } from './nfo-reader.js';
import type { PendingFileRow } from './store.js';

/**
 * The NFO reader (M25, issue #640): the file's own NFO first, the folder's
 * `movie.nfo` as the fallback; a file that cannot be read has no NFO, and a
 * file larger than the cap is not a tag file. The reads go through the
 * access, so the fake stands in for the gate and the root-folder checks.
 */

const ROOT = '/media/movies';

function fileIn(path: string): PendingFileRow {
  return {
    id: 'lf-1',
    rootFolderId: 'rf-1',
    rootPath: ROOT,
    module: 'movies',
    path,
    state: 'new',
    reason: null,
  };
}

function fakeFile(content: string, overrides: Partial<OpenMediaFile> = {}): OpenMediaFile {
  const buffer = Buffer.from(content, 'utf8');
  return {
    path: '/fake',
    rootFolderId: 'rf-1',
    size: buffer.length,
    modifiedAt: new Date(),
    inode: '1',
    device: '1',
    handle: {} as OpenMediaFile['handle'],
    read: vi.fn(async (target: Buffer, position: number) => {
      buffer.copy(target, position);
      return buffer.length;
    }),
    close: vi.fn(async () => undefined),
    ...overrides,
  };
}

const MATRIX_NFO = '<movie><title>The Matrix</title><year>1999</year><uniqueid type="tmdb">603</uniqueid></movie>';
const DUNE_NFO = '<movie><title>Dune</title><year>2021</year></movie>';
const EMPTY_NFO = '<movie></movie>';

function fakeAccess(files: Map<string, OpenMediaFile | MediaFileError>): MediaFileAccess {
  return {
    resolve: async () => {
      throw new Error('the reader only opens');
    },
    open: async (storedPath: string) => {
      const found = files.get(storedPath);
      if (found === undefined) {
        throw new MediaFileError('file_not_found');
      }
      if (found instanceof MediaFileError) {
        throw found;
      }
      return found;
    },
  };
}

describe('createNfoReader', () => {
  it('reads the file\'s own NFO', async () => {
    const readNfo = createNfoReader({
      access: fakeAccess(
        new Map([[`${ROOT}/Dune (2021)/Dune.2021.1080p.nfo`, fakeFile(MATRIX_NFO)]]),
      ),
    });
    const facts = await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'));
    expect(facts).toEqual({ tmdbId: 603, imdbId: null, title: 'The Matrix', year: 1999 });
  });

  it('falls back to the folder\'s movie.nfo', async () => {
    const readNfo = createNfoReader({
      access: fakeAccess(new Map([[`${ROOT}/Dune (2021)/movie.nfo`, fakeFile(DUNE_NFO)]])),
    });
    const facts = await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'));
    expect(facts).toEqual({ tmdbId: null, imdbId: null, title: 'Dune', year: 2021 });
  });

  it('prefers the file\'s own NFO over the folder\'s', async () => {
    const readNfo = createNfoReader({
      access: fakeAccess(
        new Map([
          [`${ROOT}/Dune (2021)/Dune.2021.1080p.nfo`, fakeFile(MATRIX_NFO)],
          [`${ROOT}/Dune (2021)/movie.nfo`, fakeFile(DUNE_NFO)],
        ]),
      ),
    });
    const facts = await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'));
    expect(facts?.title).toBe('The Matrix');
  });

  it('skips an NFO that says nothing and reads the next one', async () => {
    const readNfo = createNfoReader({
      access: fakeAccess(
        new Map([
          [`${ROOT}/Dune (2021)/Dune.2021.1080p.nfo`, fakeFile(EMPTY_NFO)],
          [`${ROOT}/Dune (2021)/movie.nfo`, fakeFile(DUNE_NFO)],
        ]),
      ),
    });
    const facts = await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'));
    expect(facts).toEqual({ tmdbId: null, imdbId: null, title: 'Dune', year: 2021 });
  });

  it('answers null when no NFO exists', async () => {
    const readNfo = createNfoReader({ access: fakeAccess(new Map()) });
    expect(await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'))).toBeNull();
  });

  it('reads the movie.nfo beside a file in the root folder itself', async () => {
    const readNfo = createNfoReader({
      access: fakeAccess(new Map([[`${ROOT}/movie.nfo`, fakeFile(DUNE_NFO)]])),
    });
    const facts = await readNfo(fileIn('Dune.2021.1080p.mkv'));
    expect(facts?.title).toBe('Dune');
  });

  it.each(
    ['file_not_found', 'file_not_readable', 'folder_unresponsive', 'folder_busy', 'file_io_error'] as const,
  )('answers null when the file cannot be read (%s)', async (code) => {
      const readNfo = createNfoReader({
        access: fakeAccess(
          new Map([[`${ROOT}/Dune.2021.1080p.nfo`, new MediaFileError(code)]]),
        ),
      });
      expect(await readNfo(fileIn('Dune.2021.1080p.mkv'))).toBeNull();
    },
  );

  it('refuses to read a file larger than the cap', async () => {
    const file = fakeFile(MATRIX_NFO, { size: 64 * 1024 + 1 });
    const readNfo = createNfoReader({
      access: {
        resolve: async () => {
          throw new Error('the reader only opens');
        },
        open: async () => file,
      },
    });
    expect(await readNfo(fileIn('Dune.2021.1080p.mkv'))).toBeNull();
    // The cap is checked before a byte is read — and the file is closed
    // either way, so the gate's thread is not held.
    expect(file.read).not.toHaveBeenCalled();
    expect(file.close).toHaveBeenCalled();
  });
});