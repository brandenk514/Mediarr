import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUDIOBOOK_SETTINGS, type RootFolderState } from '@mediarr/shared';
import type { RootFolderStatus } from '../root-folders/monitor.js';
import type { RootFolderRow } from '../root-folders/store.js';
import type { AudiobookReadSummary } from './reader.js';
import type { AudiobookScanSummary } from './store.js';
import {
  AUDIOBOOK_SCAN_STOP_REASONS,
  audiobookScanStopReason,
  runAudiobookScans,
} from './job.js';

const AUDIOBOOKS: RootFolderRow = {
  id: '11111111-1111-4111-8111-111111111111',
  moduleId: 'audiobooks',
  path: '/media/audiobooks',
  createdAt: new Date('2026-12-31T10:00:00Z'),
};
const AUDIOBOOKS_2: RootFolderRow = {
  id: '22222222-2222-4222-8222-222222222222',
  moduleId: 'audiobooks',
  path: '/media/audiobooks2',
  createdAt: AUDIOBOOKS.createdAt,
};
const TV: RootFolderRow = {
  id: '33333333-3333-4333-8333-333333333333',
  moduleId: 'tv',
  path: '/media/tv',
  createdAt: AUDIOBOOKS.createdAt,
};

function status(state: RootFolderState): RootFolderStatus {
  return { state, checkedAt: new Date() };
}

function summary(rootFolderId: string): AudiobookScanSummary {
  return {
    rootFolderId,
    files: 0,
    books: 0,
    booksAdded: 0,
    booksUpdated: 0,
    filesAdded: 0,
    filesUpdated: 0,
    linksRewritten: 0,
    booksMarkedMissing: 0,
    booksRestored: 0,
  };
}

function readSummary(rootFolderId: string): AudiobookReadSummary {
  return {
    rootFolderId,
    books: 0,
    booksUpdated: 0,
    filesProbed: 0,
    filesCached: 0,
    filesFailed: 0,
    chaptersRewritten: 0,
    linksRewritten: 0,
    filesUpdated: 0,
  };
}

/** The metadata read step that follows each folder's grouping (#405). */
function readerStub() {
  return {
    readRootFolder: vi.fn(async (rootFolderId: string) => readSummary(rootFolderId)),
  };
}

describe('audiobookScanStopReason (#404)', () => {
  it('lets the reachable states scan, and names why the others are skipped', () => {
    expect(audiobookScanStopReason('writable')).toBeNull();
    expect(audiobookScanStopReason('read_only')).toBeNull();
    expect(audiobookScanStopReason('not_found')).toBe(AUDIOBOOK_SCAN_STOP_REASONS.folder_not_found);
    expect(audiobookScanStopReason('not_a_directory')).toBe(
      AUDIOBOOK_SCAN_STOP_REASONS.folder_not_a_directory,
    );
    expect(audiobookScanStopReason('no_permission')).toBe(AUDIOBOOK_SCAN_STOP_REASONS.folder_no_permission);
    expect(audiobookScanStopReason('unresponsive')).toBe(AUDIOBOOK_SCAN_STOP_REASONS.folder_unresponsive);
    expect(audiobookScanStopReason('io_error')).toBe(AUDIOBOOK_SCAN_STOP_REASONS.folder_io_error);
    expect(audiobookScanStopReason('unknown')).toBe(AUDIOBOOK_SCAN_STOP_REASONS.folder_not_checked);
  });
});

describe('runAudiobookScans (#404)', () => {
  it('groups every reachable audiobook root folder, and only those', async () => {
    const settings = { get: vi.fn(async () => ({ ...DEFAULT_AUDIOBOOK_SETTINGS, subtitleFromFolder: true })) };
    const rootFolders = { list: vi.fn(async () => [AUDIOBOOKS, AUDIOBOOKS_2, TV]) };
    const monitor = {
      check: vi.fn(async (path: string) =>
        status(path === AUDIOBOOKS_2.path ? 'not_found' : 'writable'),
      ),
    };
    const store = {
      scanRootFolder: vi.fn(async (id: string) => summary(id)),
    };
    const reader = readerStub();
    const logger = { info: vi.fn(), warn: vi.fn() };
    const controller = new AbortController();

    await runAudiobookScans(
      { store, settings, rootFolders, monitor, logger, reader },
      controller.signal,
    );

    expect(store.scanRootFolder.mock.calls).toEqual([[AUDIOBOOKS.id, { subtitleFromFolder: true }]]);
    expect(logger.info).toHaveBeenCalledWith(
      { ...summary(AUDIOBOOKS.id) },
      'Audiobook scan finished',
    );
    // The metadata read follows the grouping of each scanned folder (#405).
    expect(reader.readRootFolder.mock.calls).toEqual([
      [AUDIOBOOKS.id, AUDIOBOOKS.path, controller.signal],
    ]);
    expect(logger.info).toHaveBeenCalledWith(
      { ...readSummary(AUDIOBOOKS.id) },
      'Audiobook metadata read finished',
    );
    // The folder the server cannot reach is skipped with a static reason —
    // its books stay as they are, the way the library scan stops (#637).
    expect(logger.warn).toHaveBeenCalledWith(
      { rootFolderId: AUDIOBOOKS_2.id, reason: 'folder_not_found' },
      'Audiobook scan skipped a root folder',
    );
    // The other module's folder is not the audiobook scan's to check.
    expect(monitor.check).not.toHaveBeenCalledWith(TV.path);
  });

  it('scans a read-only folder too', async () => {
    const settings = { get: vi.fn(async () => DEFAULT_AUDIOBOOK_SETTINGS) };
    const rootFolders = { list: vi.fn(async () => [AUDIOBOOKS]) };
    const monitor = { check: vi.fn(async () => status('read_only')) };
    const store = { scanRootFolder: vi.fn(async (id: string) => summary(id)) };
    const reader = readerStub();
    const logger = { info: vi.fn(), warn: vi.fn() };

    await runAudiobookScans(
      { store, settings, rootFolders, monitor, logger, reader },
      new AbortController().signal,
    );

    expect(store.scanRootFolder).toHaveBeenCalledTimes(1);
    expect(reader.readRootFolder).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('stops at an aborted signal', async () => {
    const settings = { get: vi.fn(async () => DEFAULT_AUDIOBOOK_SETTINGS) };
    const rootFolders = { list: vi.fn(async () => [AUDIOBOOKS, AUDIOBOOKS_2]) };
    const monitor = { check: vi.fn(async () => status('writable')) };
    const store = { scanRootFolder: vi.fn(async (id: string) => summary(id)) };
    const reader = readerStub();
    const logger = { info: vi.fn(), warn: vi.fn() };
    const controller = new AbortController();
    controller.abort();

    await runAudiobookScans(
      { store, settings, rootFolders, monitor, logger, reader },
      controller.signal,
    );

    expect(store.scanRootFolder).not.toHaveBeenCalled();
    expect(monitor.check).not.toHaveBeenCalled();
    expect(reader.readRootFolder).not.toHaveBeenCalled();
  });

  it('lets the failure of one folder end the run, keeping what already ran', async () => {
    const settings = { get: vi.fn(async () => DEFAULT_AUDIOBOOK_SETTINGS) };
    const rootFolders = { list: vi.fn(async () => [AUDIOBOOKS, AUDIOBOOKS_2]) };
    const monitor = { check: vi.fn(async () => status('writable')) };
    const store = {
      scanRootFolder: vi.fn(async (id: string) => {
        if (id === AUDIOBOOKS.id) throw new Error('disk went away');
        return summary(id);
      }),
    };
    const reader = readerStub();
    const logger = { info: vi.fn(), warn: vi.fn() };

    await expect(
      runAudiobookScans(
        { store, settings, rootFolders, monitor, logger, reader },
        new AbortController().signal,
      ),
    ).rejects.toThrow('disk went away');

    // The next trigger starts it over; the second folder was not reached,
    // and its read did not run either.
    expect(store.scanRootFolder).toHaveBeenCalledTimes(1);
    expect(monitor.check).toHaveBeenCalledTimes(1);
    expect(reader.readRootFolder).not.toHaveBeenCalled();
  });
});