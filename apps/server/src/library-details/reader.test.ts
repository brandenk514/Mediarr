import { chmod, mkdir, mkdtemp, realpath, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMediaFileAccess, MediaFileError } from '../media-files/access.js';
import { createFsGate } from '../media-files/fs-gate.js';
import type { Probe, ProbeResult } from './ffprobe.js';
import { createFileReader } from './reader.js';
import type { FileDetailsStore, FileToRead } from './store.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

const runningAsRoot = process.getuid?.() === 0;
const DETAILS = { details: { container: 'matroska' } } as ProbeResult;
const DAMAGED: ProbeResult = { error: 'not_recognized' };
const NOW = new Date(Date.UTC(2026, 11, 27));

let root: string;
let path: string;
let file: FileToRead;
const save = vi.fn<FileDetailsStore['save']>();
const getFile = vi.fn<FileDetailsStore['file']>();

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'mediarr-reader-')));
  await mkdir(join(root, 'Film'));
  path = join(root, 'Film', 'film.mkv');
  await writeFile(path, 'film');
  save.mockReset();
  getFile.mockReset();
  file = {
    ...{ id: 'f1', rootPath: root, path: 'Film/film.mkv' },
    ...{ size: 1, modifiedAt: new Date(0), inode: '1', device: '1' },
  };
});
afterEach(() => rm(root, { recursive: true, force: true }));

function readerWith(probe: Probe) {
  return createFileReader({
    store: { save, file: getFile },
    access: createMediaFileAccess({
      rootFolderStore: {
        list: async () => [{ id: 'r', moduleId: 'movies', path: root, createdAt: NOW }],
      },
      gate: createFsGate(),
    }),
    probe,
    now: () => NOW,
  });
}
const read = (probe: Probe) => readerWith(probe).read(file, { background: true });

describe('createFileReader', () => {
  it('stores the details with the facts of the version it read, not of the last scan', async () => {
    expect(await read(async () => DETAILS)).toBe(DETAILS);
    const stats = await stat(path, { bigint: true });
    expect(save).toHaveBeenCalledExactlyOnceWith(
      'f1',
      expect.objectContaining({
        size: 4,
        modifiedAt: new Date(Number(stats.mtimeMs)),
        inode: String(stats.ino),
        device: String(stats.dev),
      }),
      DETAILS,
      NOW,
    );
  });

  it('records a damaged file, and an empty one without running anything', async () => {
    await read(async () => DAMAGED);
    expect(save).toHaveBeenLastCalledWith('f1', expect.anything(), DAMAGED, NOW);
    await writeFile(path, '');
    const probe = vi.fn<Probe>();
    expect(await read(probe)).toEqual({ error: 'empty_file' });
    expect(probe).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it.skipIf(runningAsRoot)('records a file it may not read', async () => {
    await chmod(path, 0);
    expect(await read(vi.fn<Probe>())).toEqual({ error: 'no_permission' });
    expect(save).toHaveBeenCalledOnce();
  });

  it('stores no failure when the disk went away, or the file changed meanwhile', async () => {
    await read(async () => {
      await writeFile(path, 'a longer film');
      return DAMAGED;
    });
    await read(async () => {
      await utimes(path, 1, 1);
      return DAMAGED;
    });
    await expect(
      read(async () => {
        await unlink(path);
        return DAMAGED;
      }),
    ).rejects.toBeInstanceOf(MediaFileError);
    expect(save).not.toHaveBeenCalled();
  });

  it('blames the folder when the program cannot even be killed', async () => {
    await expect(read(async () => 'stuck')).rejects.toMatchObject({ code: 'folder_unresponsive' });
    expect(save).not.toHaveBeenCalled();
  });

  it('closes the file, also when the program fails', async () => {
    let fd = -1;
    const probe: Probe = async (given) => {
      fd = given;
      throw new Error('no memory');
    };
    await expect(read(probe)).rejects.toThrow('no memory');
    await expect(stat(`/proc/self/fd/${fd}`)).rejects.toThrow();
  });

  it('reads for playback only what is not stored, and tries a failure again', async () => {
    const probe = vi.fn<Probe>(async () => DETAILS);
    const reader = readerWith(probe);
    getFile.mockResolvedValueOnce({ file, stored: DETAILS });
    expect(await reader.details('f1')).toBe(DETAILS);
    expect(probe).not.toHaveBeenCalled();
    for (const stored of [null, DAMAGED]) {
      getFile.mockResolvedValueOnce({ file, stored });
      expect(await reader.details('f1')).toBe(DETAILS);
    }
    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenLastCalledWith(expect.any(Number), { background: false });
    getFile.mockResolvedValueOnce(null);
    expect(await reader.details('gone')).toBeNull();
  });

  it('reads a file once for everyone who wants to play it at the same time', async () => {
    let finish = (_result: ProbeResult) => {};
    const probe = vi.fn<Probe>(() => new Promise((resolve) => (finish = resolve)));
    const reader = readerWith(probe);
    const play = () => reader.read(file, { background: false });
    const both = Promise.all([play(), play()]);
    await vi.waitFor(() => expect(probe).toHaveBeenCalled());
    finish(DAMAGED);
    await expect(both).resolves.toEqual([DAMAGED, DAMAGED]);
    expect(probe).toHaveBeenCalledOnce();
    // Only while it runs: a damaged file may have been repaired since.
    const again = play();
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    finish(DETAILS);
    await expect(again).resolves.toBe(DETAILS);
  });

  it('reads few files at once for playback, and refuses more than can wait', async () => {
    const finish: Array<() => void> = [];
    let mostAtOnce = 0;
    let atOnce = 0;
    const reader = readerWith(async () => {
      atOnce += 1;
      mostAtOnce = Math.max(mostAtOnce, atOnce);
      await new Promise<void>((resolve) => finish.push(resolve));
      atOnce -= 1;
      return DETAILS;
    });
    const play = (id: number) => reader.read({ ...file, id: `f${id}` }, { background: false });
    const accepted = Promise.allSettled(Array.from({ length: 24 }, (_, id) => play(id)));
    await expect(play(24)).rejects.toMatchObject({ code: 'folder_busy' });
    // The background job is not held up.
    const background = reader.read({ ...file, id: 'job' }, { background: true });
    await vi.waitFor(() => expect(finish).toHaveLength(5));
    expect(mostAtOnce).toBe(5);
    let ended = 0;
    while (ended < 25) {
      await vi.waitFor(() => expect(finish.length).toBeGreaterThan(ended));
      finish.at(ended)!();
      ended += 1;
    }
    await background;
    expect((await accepted).every(({ status }) => status === 'fulfilled')).toBe(true);
    expect(mostAtOnce).toBe(5);
    // Every place is free again.
    const last = play(25);
    await vi.waitFor(() => expect(finish).toHaveLength(26));
    finish[25]!();
    await expect(last).resolves.toBe(DETAILS);
  });

  it('frees its place when reading fails', async () => {
    const reader = readerWith(async () => {
      throw new Error('no memory');
    });
    for (let id = 0; id < 30; id += 1) {
      await expect(
        reader.read({ ...file, id: `f${id}` }, { background: false }),
      ).rejects.toThrow('no memory');
    }
  });
});
