/**
 * Runs against real temp directories: symlinks and errno values only prove
 * themselves on an actual filesystem.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMediaFileAccess, MediaFileError, mediaFileErrorBody } from './access.js';
import { createFsGate, FsGateError, type FsGate } from './fs-gate.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

const runningAsRoot = process.getuid?.() === 0;

let base: string;
let media: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'mediarr-access-')));
  media = join(base, 'media');
  await mkdir(join(media, 'Show'), { recursive: true });
  await writeFile(join(media, 'Show', 'S01E01.mkv'), 'video');
  await mkdir(join(base, 'media-private'));
  await writeFile(join(base, 'media-private', 'secret.txt'), 'secret');
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function accessTo(folder: string, gate: FsGate = createFsGate()) {
  return createMediaFileAccess({
    rootFolderStore: {
      list: async () => [
        { id: 'rf-other', moduleId: 'movies', path: join(base, 'offline'), createdAt: new Date(0) },
        { id: 'rf-1', moduleId: 'tv', path: folder, createdAt: new Date(0) },
      ],
    },
    gate,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(MediaFileError);
  // A message ends up in logs and answers: no path in it.
  expect((error as MediaFileError).message).toBe((error as MediaFileError).code);
  return (error as MediaFileError).code;
}

describe('createMediaFileAccess', () => {
  it('lists the files next to one, but only inside a root folder', async () => {
    await mkdir(join(media, 'Show', 'Extras'));
    await writeFile(join(media, 'Show', 'S01E01.en.srt'), '');
    const access = accessTo(media);
    const names = await access.filesBeside(join(media, 'Show', 'S01E01.mkv'));
    expect(names.sort()).toEqual(['S01E01.en.srt', 'S01E01.mkv']);
    const outside = access.filesBeside(join(base, 'media-private', 'secret.txt'));
    await expect(codeOf(outside)).resolves.toBe('file_outside_root_folder');
  });

  it('lists the files in a folder, but only inside a root folder', async () => {
    await mkdir(join(media, 'Show', 'Extras'));
    const access = accessTo(media);
    await expect(access.filesIn(join(media, 'Show'))).resolves.toEqual(['S01E01.mkv']);
    await expect(codeOf(access.filesIn(join(base, 'media-private')))).resolves.toBe(
      'file_outside_root_folder',
    );
    await symlink(join(base, 'media-private'), join(media, 'Link'));
    await expect(codeOf(access.filesIn(join(media, 'Link')))).resolves.toBe(
      'file_outside_root_folder',
    );
  });

  it('reads a part of an open file, in the turn of its root folder', async () => {
    const folders: string[] = [];
    let broken = false;
    const gate: FsGate = {
      async run(folder, task) {
        folders.push(folder);
        if (broken) throw new FsGateError('unresponsive');
        return task();
      },
    };
    const file = await accessTo(media, gate).open(join(media, 'Show', 'S01E01.mkv'));
    try {
      const target = Buffer.alloc(10);
      await expect(file.read(target, 2)).resolves.toBe(3);
      expect(target.toString('utf8', 0, 3)).toBe('deo');
      await expect(file.read(target, 5)).resolves.toBe(0);
      expect(folders).toEqual([media, media, media]);
      broken = true;
      expect(await codeOf(file.read(target, 0))).toBe('folder_unresponsive');
    } finally {
      await file.handle.close();
    }
  });

  it('closes an open file in the turn of its root folder, and is not given up on', async () => {
    const turns: unknown[] = [];
    const gate: FsGate = {
      async run(folder, task, options) {
        turns.push([folder, options]);
        return task();
      },
    };
    const file = await accessTo(media, gate).open(join(media, 'Show', 'S01E01.mkv'));
    await file.close();
    expect(turns).toEqual([
      [media, undefined],
      [media, { mustRun: true }],
    ]);
    expect(file.handle.fd).toBe(-1);
  });

  it('returns the real path and the facts of a file in a root folder', async () => {
    const file = join(media, 'Show', 'S01E01.mkv');
    await expect(accessTo(media).resolve(file)).resolves.toMatchObject({
      path: file,
      rootFolderId: 'rf-1',
      size: 5,
      modifiedAt: expect.any(Date),
    });
  });

  it.each([
    'Amélie 🎬 (2001) [1080p] {x}.mkv',
    'Ame\u0301lie.mkv',
    'line\nbreak\t"quotes" \'n\' $(sh) `x`; rm.mkv',
    'back\\slash..mkv',
    ' space at both ends ',
    '-rf.mkv',
    '..hidden.mkv',
    '%2e%2e%2fencoded.mkv',
  ])('opens a file with unusual characters in its name: %j', async (name) => {
    await writeFile(join(media, name), 'x');
    await expect(accessTo(media).resolve(`${media}/${name}`)).resolves.toMatchObject({
      path: `${media}/${name}`,
    });
  });

  it('works when the root folder is itself a symlink', async () => {
    const link = join(base, 'link');
    await symlink(media, link);
    await expect(accessTo(link).resolve(join(link, 'Show', 'S01E01.mkv'))).resolves.toMatchObject({
      path: join(media, 'Show', 'S01E01.mkv'),
    });
    await symlink(join(base, 'media-private'), join(media, 'escape'));
    expect(await codeOf(accessTo(link).resolve(join(link, 'escape', 'secret.txt')))).toBe(
      'file_outside_root_folder',
    );
  });

  it('follows a symlink that stays inside the root folder', async () => {
    await symlink(join(media, 'Show'), join(media, 'Alias'));
    await expect(
      accessTo(media).resolve(join(media, 'Alias', 'S01E01.mkv')),
    ).resolves.toMatchObject({ path: join(media, 'Show', 'S01E01.mkv') });
  });

  it('refuses symlinks that lead outside, both to a file and through a folder', async () => {
    await symlink(join(base, 'media-private', 'secret.txt'), join(media, 'file.mkv'));
    await symlink(join(base, 'media-private'), join(media, 'folder'));
    const access = accessTo(media);
    expect(await codeOf(access.resolve(join(media, 'file.mkv')))).toBe('file_outside_root_folder');
    expect(await codeOf(access.resolve(join(media, 'folder', 'secret.txt')))).toBe(
      'file_outside_root_folder',
    );
  });

  it('refuses stored paths outside the root folders, however they are spelled', async () => {
    const access = accessTo(media);
    for (const stored of [
      '/etc/passwd',
      join(base, 'media-private', 'secret.txt'),
      `${media}/../media-private/secret.txt`,
      `${media}/Show/../../media-private/secret.txt`,
      `${media}/Show/S01E01.mkv\0.txt`,
      'Show/S01E01.mkv',
      media,
      '',
    ]) {
      expect(await codeOf(access.resolve(stored))).toBe('file_outside_root_folder');
    }
  });

  it('says why a file inside a root folder cannot be opened', async () => {
    const access = accessTo(media);
    expect(await codeOf(access.resolve(join(media, 'gone.mkv')))).toBe('file_not_found');
    expect(await codeOf(access.resolve(join(base, 'offline', 'a.mkv')))).toBe('file_not_found');
    expect(await codeOf(access.resolve(join(media, 'Show')))).toBe('not_a_file');
    await symlink(join(media, 'loop'), join(media, 'loop'));
    expect(await codeOf(access.resolve(join(media, 'loop')))).toBe('file_not_found');
  });

  // Root may read everything, so this would prove nothing.
  it.skipIf(runningAsRoot)('says when the server may not read the file', async () => {
    const file = join(media, 'Show', 'S01E01.mkv');
    await chmod(file, 0o000);
    expect(await codeOf(accessTo(media).resolve(file))).toBe('file_not_readable');
  });

  it.each([
    ['unresponsive', 'folder_unresponsive'],
    ['busy', 'folder_busy'],
  ] as const)('reports a folder the gate calls %s', async (code, expected) => {
    const gate: FsGate = { run: () => Promise.reject(new FsGateError(code)) };
    expect(await codeOf(accessTo(media, gate).resolve(join(media, 'a.mkv')))).toBe(expected);
  });
});

describe('mediaFileErrorBody', () => {
  it('gives the reason to admins only', () => {
    const error = new MediaFileError('folder_unresponsive');
    expect(mediaFileErrorBody(error, 'admin')).toEqual({ error: 'folder_unresponsive' });
    expect(mediaFileErrorBody(error, 'user')).toEqual({ error: 'file_unreachable' });
  });
});

describe('open', () => {
  it('opens the file for reading, with the facts of what it opened', async () => {
    const file = join(media, 'Show', 'S01E01.mkv');
    const { handle, ...facts } = await accessTo(media).open(file);
    try {
      expect(await handle.readFile('utf8')).toBe('video');
      expect(facts).toMatchObject({ path: file, size: 5, inode: String((await stat(file)).ino) });
      await expect(handle.write('x')).rejects.toThrow();
    } finally {
      await handle.close();
    }
  });

  it('refuses what resolve refuses', async () => {
    const link = join(media, 'Show', 'link.mkv');
    await symlink(join(base, 'media-private', 'secret.txt'), link);
    expect(await codeOf(accessTo(media).open(link))).toBe('file_outside_root_folder');
    expect(await codeOf(accessTo(media).open(join(media, 'Show')))).toBe('not_a_file');
    expect(await codeOf(accessTo(media).open(join(media, 'none.mkv')))).toBe('file_not_found');
  });

  it('closes a file that was opened after the gate gave up on it', async () => {
    let finished: Promise<unknown> = Promise.resolve();
    const gate: FsGate = {
      run: async (_folder, task) => {
        // As with a drive that answers too late.
        finished = new Promise((resolve) => setTimeout(resolve, 20)).then(task);
        finished.catch(() => undefined);
        throw new FsGateError('unresponsive');
      },
    };
    const opening = accessTo(media, gate).open(join(media, 'Show', 'S01E01.mkv'));
    expect(await codeOf(opening)).toBe('folder_unresponsive');
    await expect(finished).rejects.toBeInstanceOf(MediaFileError);
  });
});
