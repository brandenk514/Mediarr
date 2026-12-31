import { describe, expect, it, vi } from 'vitest';
import { MediaFileError, type MediaFileAccess, type OpenMediaFile } from '../media-files/access.js';
import type { Logger } from '../lib/logger.js';
import { MAX_NFO_BYTES } from './nfo.js';
import { createNfoReader } from './nfo-reader.js';
import type { PendingFileRow } from './store.js';

/**
 * The NFO reader (M25, issue #640): the file's own NFO first, the folder's
 * `movie.nfo` as the fallback — for the file it names, not for every file
 * in a folder of several titles (#687 review); a file that cannot be read
 * has no NFO, and a file larger than the cap is not a tag file. The reads
 * go through the access, so the fake stands in for the gate and the
 * root-folder checks.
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
    firstSeenAt: new Date(0),
    candidates: null,
    chosen: null,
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
const HEAT_NFO = '<movie><title>Heat</title><year>1995</year></movie>';
const EMPTY_NFO = '<movie></movie>';

function fakeAccess(files: Map<string, OpenMediaFile | MediaFileError>): MediaFileAccess {
  return {
    resolve: async () => {
      throw new Error('the reader only opens');
    },
    filesBeside: async () => [],
    filesIn: async () => [],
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

const warn = vi.fn();

function createReader({
  access,
  alone = false,
}: {
  access: MediaFileAccess;
  /** Whether the file is the only one of its folder. */
  alone?: boolean;
}) {
  return createNfoReader({
    access,
    store: { isAloneInFolder: async () => alone },
    logger: { warn } as unknown as Pick<Logger, 'warn'>,
  });
}

describe('createNfoReader', () => {
  it('reads the file\'s own NFO', async () => {
    const readNfo = createReader({
      access: fakeAccess(
        new Map([[`${ROOT}/Dune (2021)/Dune.2021.1080p.nfo`, fakeFile(MATRIX_NFO)]]),
      ),
    });
    const facts = await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'));
    expect(facts).toEqual({ tmdbId: 603, imdbId: null, title: 'The Matrix', year: 1999 });
  });

  it('falls back to the folder\'s movie.nfo', async () => {
    const readNfo = createReader({
      access: fakeAccess(new Map([[`${ROOT}/Dune (2021)/movie.nfo`, fakeFile(DUNE_NFO)]])),
    });
    const facts = await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'));
    expect(facts).toEqual({ tmdbId: null, imdbId: null, title: 'Dune', year: 2021 });
  });

  it('prefers the file\'s own NFO over the folder\'s', async () => {
    const readNfo = createReader({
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
    const readNfo = createReader({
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
    const readNfo = createReader({ access: fakeAccess(new Map()) });
    expect(await readNfo(fileIn('Dune (2021)/Dune.2021.1080p.mkv'))).toBeNull();
  });

  it('reads the movie.nfo beside a file in the root folder itself', async () => {
    const readNfo = createReader({
      access: fakeAccess(new Map([[`${ROOT}/movie.nfo`, fakeFile(DUNE_NFO)]])),
    });
    const facts = await readNfo(fileIn('Dune.2021.1080p.mkv'));
    expect(facts?.title).toBe('Dune');
  });

  it('lets the folder\'s movie.nfo speak for the file it names (#687 review)', async () => {
    // A folder that holds several movies: the movie.nfo names the one it
    // belongs to, and that file still gets the curated NFO.
    const readNfo = createReader({
      access: fakeAccess(new Map([[`${ROOT}/Action/movie.nfo`, fakeFile(HEAT_NFO)]])),
    });
    const facts = await readNfo(fileIn('Action/Heat.1995.1080p.BluRay.mkv'));
    expect(facts).toEqual({ tmdbId: null, imdbId: null, title: 'Heat', year: 1995 });
  });

  it('ignores the folder\'s movie.nfo for a file that names a different movie (#687 review)', async () => {
    const readNfo = createReader({
      access: fakeAccess(new Map([[`${ROOT}/Action/movie.nfo`, fakeFile(HEAT_NFO)]])),
    });
    // One movie.nfo cannot speak for every file in a folder of several
    // titles: Alien names its own movie, so it goes on without an NFO and
    // identification reads the claims of its own name (#687 review).
    expect(await readNfo(fileIn('Action/Alien.1979.1080p.BluRay.mkv'))).toBeNull();
  });

  it('still reads the folder\'s movie.nfo when the file names no title (#687 review)', async () => {
    const readNfo = createReader({
      access: fakeAccess(new Map([[`${ROOT}/Action/movie.nfo`, fakeFile(HEAT_NFO)]])),
    });
    // '1080p.mkv' parses to no title — it claims nothing, so the folder's
    // movie.nfo speaks for it.
    const facts = await readNfo(fileIn('Action/1080p.mkv'));
    expect(facts).toEqual({ tmdbId: null, imdbId: null, title: 'Heat', year: 1995 });
  });

  it.each(['file_not_found', 'file_not_readable'] as const)(
    'answers null when the file simply has no NFO (%s)',
    async (code) => {
      const readNfo = createReader({
        access: fakeAccess(
          new Map([[`${ROOT}/Dune.2021.1080p.nfo`, new MediaFileError(code)]]),
        ),
      });
      expect(await readNfo(fileIn('Dune.2021.1080p.mkv'))).toBeNull();
    },
  );

  it.each(['folder_unresponsive', 'folder_busy', 'file_io_error'] as const)(
    'throws when the folder cannot answer right now (%s) — the file waits',
    async (code) => {
      // An NFO that cannot be read RIGHT NOW is not "no NFO" (#687
      // review): the folder did not answer, is busy, or the read failed —
      // all may succeed on the next run, and identifying the file by its
      // name meanwhile would never be corrected. The read throws; the
      // run's per-file handling leaves the file waiting.
      const readNfo = createReader({
        access: fakeAccess(
          new Map([[`${ROOT}/Dune.2021.1080p.nfo`, new MediaFileError(code)]]),
        ),
      });
      await expect(readNfo(fileIn('Dune.2021.1080p.mkv'))).rejects.toThrow(MediaFileError);
    },
  );

  it('refuses to read a file larger than the cap', async () => {
    const file = fakeFile(MATRIX_NFO, { size: MAX_NFO_BYTES + 1 });
    const readNfo = createReader({
      access: {
        resolve: async () => {
          throw new Error('the reader only opens');
        },
        filesBeside: async () => [],
        filesIn: async () => [],
        open: async () => file,
      },
    });
    expect(await readNfo(fileIn('Dune.2021.1080p.mkv'))).toBeNull();
    // The cap is checked before a byte is read — and the file is closed
    // either way, so the gate's thread is not held.
    expect(file.read).not.toHaveBeenCalled();
    expect(file.close).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      { libraryFileId: 'lf-1', size: MAX_NFO_BYTES + 1 },
      'NFO file is too large to read',
    );
  });

  it('does not wait for the close, nor fail with it (#687 review)', async () => {
    for (const close of [
      () => new Promise<void>(() => undefined),
      () => Promise.reject(new Error('drive went offline')),
    ]) {
      const readNfo = createReader({
        access: fakeAccess(new Map([[`${ROOT}/Heat.nfo`, fakeFile(HEAT_NFO, { close })]])),
      });
      expect((await readNfo(fileIn('Heat.mkv')))?.title).toBe('Heat');
    }
  });

  it.each([
    ['a made-up name', 'Heat (1995)/abc123xyz.mkv', true, 'Heat'],
    ['a name in another language', 'Heat (1995)/Fuego.contra.Fuego.1995.mkv', true, 'Heat'],
    ['a name with another year', 'Heat (1995)/Alien.1979.mkv', true, undefined],
    ['a made-up name beside other files', 'Heat (1995)/abc123xyz.mkv', false, undefined],
  ])('lets movie.nfo speak for %s or not (#687 review)', async (_case, path, alone, title) => {
    const readNfo = createReader({
      access: fakeAccess(new Map([[`${ROOT}/Heat (1995)/movie.nfo`, fakeFile(HEAT_NFO)]])),
      alone,
    });
    expect((await readNfo(fileIn(path)))?.title).toBe(title);
  });

  it('reads the movie.nfo beside a disc folder (#687 review)', async () => {
    const readNfo = createReader({
      access: fakeAccess(new Map([[`${ROOT}/Heat (1995)/movie.nfo`, fakeFile(HEAT_NFO)]])),
    });
    expect((await readNfo(fileIn('Heat (1995)/VIDEO_TS/VTS_01_1.VOB')))?.title).toBe('Heat');
  });
});