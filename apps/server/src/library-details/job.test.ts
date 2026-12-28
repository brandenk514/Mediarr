import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaFileError } from '../media-files/access.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import type { ProbeResult } from './ffprobe.js';
import { runFileReading } from './job.js';
import type { FileToRead } from './store.js';

const DETAILS = { details: {} } as ProbeResult;

/** The files that are left, by root folder. */
let left: Map<string, string[]>;
const read = vi.fn<(file: FileToRead) => Promise<ProbeResult>>();
const rest = vi.fn(async () => undefined);
const logger = { info: vi.fn(), warn: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  left = new Map([
    ['a', ['1', '2', '3']],
    ['b', ['4']],
  ]);
  read.mockResolvedValue(DETAILS);
});

function run(signal = new AbortController().signal, stoppedAt?: Map<string, string>) {
  return runFileReading({
    store: {
      folders: async () => [...left.keys()].map((id) => ({ id, path: `/${id}` })),
      unread: async ({ rootFolderId, after, limit }) =>
        left
          .get(rootFolderId)!
          .filter((path) => after === null || path > after)
          .slice(0, limit)
          .map((path) => ({ path }) as FileToRead),
    },
    reader: { read },
    logger,
    signal,
    stoppedAt,
    rest,
  });
}
const pathsRead = () => read.mock.calls.map(([file]) => file.path);

describe('runFileReading', () => {
  it('reads every folder, and goes on after unreadable and missing files', async () => {
    read.mockResolvedValueOnce({ error: 'timed_out' });
    read.mockRejectedValueOnce(new MediaFileError('file_not_found'));
    expect(await run()).toEqual({ read: 2, unreadable: 1, skipped: 1, foldersStopped: 0 });
    expect(pathsRead()).toEqual(['1', '2', '3', '4']);
    // It leaves the disk alone after every file.
    expect(rest).toHaveBeenCalledTimes(4);
  });

  it('gets through more files than fit in a page, each once', async () => {
    const paths = Array.from({ length: 250 }, (_, index) => String(1000 + index));
    left = new Map([['a', paths]]);
    await run();
    expect(pathsRead()).toEqual(paths);
  });

  it('leaves a folder that does not answer, and reads the others', async () => {
    read.mockRejectedValueOnce(new MediaFileError('folder_unresponsive'));
    expect(await run()).toMatchObject({ read: 1, foldersStopped: 1 });
    expect(pathsRead()).toEqual(['1', '4']);
  });

  it('gets past a file that hangs every time, and still reads the ones before it', async () => {
    const stoppedAt = new Map<string, string>();
    read.mockImplementation(async ({ path }) => {
      if (path === '2') throw new MediaFileError('folder_unresponsive');
      for (const [id, paths] of left) left.set(id, paths.filter((each) => each !== path));
      return DETAILS;
    });
    await run(undefined, stoppedAt);
    expect(pathsRead()).toEqual(['1', '2', '4']);
    left.get('a')!.unshift('0');
    read.mockClear();
    expect(await run(undefined, stoppedAt)).toMatchObject({ read: 2, foldersStopped: 1 });
    expect(pathsRead()).toEqual(['3', '0', '2']);
    // It answers again.
    read.mockReset();
    read.mockResolvedValue(DETAILS);
    left.set('a', ['2']);
    expect(await run(undefined, stoppedAt)).toMatchObject({ read: 1, foldersStopped: 0 });
    expect(stoppedAt.size).toBe(0);
  });

  it('ends quietly on a shutdown', async () => {
    const abort = new AbortController();
    read.mockImplementationOnce(async () => {
      abort.abort();
      throw abort.signal.reason;
    });
    await run(abort.signal);
    expect(pathsRead()).toEqual(['1']);
  });

  it('ends with a warning without ffprobe, and fails on anything unexpected', async () => {
    read.mockRejectedValueOnce(new ToolMissingError('ffprobe'));
    await run();
    expect(logger.warn).toHaveBeenCalledWith({ code: 'tool_missing' }, expect.any(String));
    expect(pathsRead()).toEqual(['1']);
    read.mockRejectedValueOnce(new Error('database'));
    await expect(run()).rejects.toThrow('database');
  });
});
