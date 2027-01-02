/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createArtworkCache, type PictureRef } from './cache.js';

/**
 * The artwork cache (issue #644) with the removals the cover routes make
 * (#410): every version of one title's picture goes at once, and nothing
 * else — not another title's, not the other kind in the same module
 * folder, not a file that is not one of Mediarr's.
 */

let folder: string | undefined;
afterEach(async () => {
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

const picture = () => new Map([[600, Buffer.from('jpeg')]]);
const TITLE = '11111111-1111-4111-8111-111111111111';
const VERSION = '0123456789abcdef';

async function prepared() {
  const dir = await mkdtemp(join(tmpdir(), 'mediarr-artwork-cache-'));
  folder = dir;
  const created = createArtworkCache(dir);
  await created.prepare();
  return { created, dir };
}

describe('the artwork cache (#644, #410)', () => {
  it('removes every version of one title\'s picture, and only that', async () => {
    const { created, dir } = await prepared();
    const book: PictureRef = { kind: 'audiobook', titleId: TITLE, type: 'cover', version: VERSION };
    const older = { ...book, version: 'fedcba9876543210' };
    const otherTitle = { ...book, titleId: '22222222-2222-4222-8222-222222222222' };
    const author: PictureRef = {
      kind: 'audiobookAuthor',
      titleId: TITLE,
      type: 'cover',
      version: VERSION,
    };
    await created.write(book, picture());
    await created.write(older, picture());
    await created.write(otherTitle, picture());
    await created.write(author, picture());
    // Files that are not one of Mediarr's stay, whatever they are named.
    await writeFile(join(dir, 'audiobooks', 'notes.txt'), 'x');
    await writeFile(
      join(dir, 'audiobooks', `audiobook-${TITLE}-cover-nothing-600.jpg`),
      'x',
    );

    await created.remove({ kind: 'audiobook', titleId: TITLE, type: 'cover' });

    expect((await readdir(join(dir, 'audiobooks'))).sort()).toEqual([
      `audiobook-${TITLE}-cover-nothing-600.jpg`,
      `audiobook-22222222-2222-4222-8222-222222222222-cover-${VERSION}-600.jpg`,
      `audiobookAuthor-${TITLE}-cover-${VERSION}-600.jpg`,
      'notes.txt',
    ]);
    expect(await created.files()).toEqual(
      new Set([
        `audiobooks/audiobook-22222222-2222-4222-8222-222222222222-cover-${VERSION}-600.jpg`,
        `audiobooks/audiobookAuthor-${TITLE}-cover-${VERSION}-600.jpg`,
      ]),
    );
  });
});