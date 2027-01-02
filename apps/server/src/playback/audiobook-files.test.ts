import { describe, expect, it, vi } from 'vitest';
import type { FileDetails } from '../library-details/details.js';
import type { ProbeResult } from '../library-details/ffprobe.js';
import type { FileToRead } from '../library-details/store.js';
import { MediaFileError } from '../media-files/access.js';
import { createAudiobookFiles } from './audiobook-files.js';

const DATE = new Date(1_700_000_000_000);
const file = (id: string): FileToRead => ({
  ...{ id, rootPath: '/audiobooks', path: `Book/${id}.mp3`, size: 10, modifiedAt: DATE },
  ...{ inode: '1', device: '1' },
});
const sound = (durationMs: number) => ({ details: { durationMs } as unknown as FileDetails });
const lengths = (read: (FileDetails | null)[] | 'still_reading') =>
  read === 'still_reading' ? read : read.map((details) => details?.durationMs ?? null);

function setup(stored: Record<string, ProbeResult | null>, waitMs = 1_000) {
  const state = { now: 0, size: 10 };
  const known = new Map(Object.entries(stored));
  const read = vi.fn(async (_file: FileToRead): Promise<ProbeResult> => sound(7));
  const files = createAudiobookFiles({
    details: {
      files: async (ids) =>
        new Map(ids.map((id) => [id, { file: file(id), stored: known.get(id) ?? null }])),
    },
    reader: { read },
    access: {
      resolve: async (path) => ({ path, rootFolderId: 'r', size: state.size, modifiedAt: DATE }),
    },
    ...{ waitMs, now: () => state.now },
  });
  return { files, known, read, state };
}

describe('createAudiobookFiles', () => {
  it('takes what the scan stored, and reads only the rest', async () => {
    const { files, read } = setup({ a: sound(1), b: { error: 'not_recognized' }, c: null });
    expect(lengths(await files.read(['a', 'b', 'c'].map(file)))).toEqual([1, null, 7]);
    expect(read.mock.calls.map(([{ id }]) => id)).toEqual(['c']);
  });

  it('reads a file again that failed for a reason that may pass', async () => {
    const { files } = setup({ a: { error: 'timed_out' } });
    expect(lengths(await files.read([file('a')]))).toEqual([7]);
  });

  it('gives a file up only when it fails twice, and tries it again later', async () => {
    const { files, read, state } = setup({ a: null });
    read.mockResolvedValue({ error: 'timed_out' });
    await expect(files.read([file('a')])).rejects.toMatchObject({ code: 'file_io_error' });
    expect(lengths(await files.read([file('a')]))).toEqual([null]);
    expect(lengths(await files.read([file('a')]))).toEqual([null]);
    expect(read).toHaveBeenCalledTimes(2);
    read.mockResolvedValue(sound(7));
    state.now = 11 * 60_000;
    expect(lengths(await files.read([file('a')]))).toEqual([7]);
  });

  it.each(['folder_busy', 'folder_unresponsive', 'file_io_error'] as const)(
    'does not take %s for a damaged file',
    async (code) => {
      const { files, read } = setup({ a: null });
      read.mockRejectedValue(new MediaFileError(code));
      await expect(files.read([file('a')])).rejects.toMatchObject({ code });
      await expect(files.read([file('a')])).rejects.toMatchObject({ code });
    },
  );

  it('has no length for a file that is not there', async () => {
    const { files, read } = setup({ a: null });
    read.mockRejectedValue(new MediaFileError('file_not_found'));
    expect(lengths(await files.read([file('a')]))).toEqual([null]);
  });

  it('reads two files at once for all books, and once for everyone who asks', async () => {
    const { files, read } = setup({});
    let running = 0;
    let most = 0;
    read.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return sound(7);
    });
    const [one, two] = [['a', 'b', 'c'].map(file), ['c', 'd', 'e'].map(file)];
    await Promise.all([files.read(one), files.read(two)]);
    expect(most).toBe(2);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it('answers in time, and goes on reading for the next call', async () => {
    const { files, read, known } = setup({ a: null }, 5);
    let finish: (result: ProbeResult) => void = () => undefined;
    read.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    expect(await files.read([file('a')])).toBe('still_reading');
    finish(sound(9));
    await vi.waitFor(async () => expect(lengths(await files.read([file('a')]))).toEqual([9]));
    expect(read).toHaveBeenCalledTimes(1);
    expect(known.get('a')).toBeNull();
  });

  it('notices another version once, and does not read it at every start', async () => {
    const { files, known, read, state } = setup({ a: sound(1) });
    expect(await files.hasChanged(file('a'))).toBe(false);
    state.size = 20;
    expect(await files.hasChanged(file('a'))).toBe(true);
    // What the reader stored is not of the version that the last scan saw.
    known.set('a', null);
    expect(lengths(await files.read([file('a')]))).toEqual([7]);
    expect(await files.hasChanged(file('a'))).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    // After the next scan, the stored details count again.
    expect(lengths(await files.read([{ ...file('a'), size: 20 }]))).toEqual([7]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
