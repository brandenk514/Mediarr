import { DOWNLOAD_IMPORT_REASON } from '@mediarr/shared';
import { describe, expect, it } from 'vitest';
import {
  IO_ERROR_RETRY_MS,
  LOCAL_FAILURE_REASONS,
  STALE_GRAB_MS,
  isRetryDue,
  selectExpiredSentGrabs,
  type TrackedImport,
} from './failures.js';

describe('LOCAL_FAILURE_REASONS', () => {
  it('sends auto-search after another release only when the download was at fault', () => {
    const searchesAgain = DOWNLOAD_IMPORT_REASON.options.filter(
      (reason) => !LOCAL_FAILURE_REASONS.includes(reason),
    );
    // #281's expiry verdicts search again: the download died or never
    // finished — the item is still wanted. #284's refusal and #252's
    // unresolved link are release faults too: another release is worth
    // searching after the failed-grab cooldown.
    expect(searchesAgain).toEqual([
      'no_files',
      'unparseable',
      'torrent_gone',
      'stale',
      'add_rejected',
      'link_unresolved',
    ]);
  });
});

describe('selectExpiredSentGrabs', () => {
  const now = new Date('2026-12-24T00:00:00Z');

  function sent(
    id: string,
    overrides: { torrentId?: string | null; createdAt?: Date } = {},
  ) {
    return {
      id,
      title: `title-${id}`,
      torrentId: `t-${id}`,
      createdAt: new Date('2026-12-23T00:00:00Z'),
      ...overrides,
    };
  }

  it('expires grabs whose torrent left the client and ones past the stale window', () => {
    const result = selectExpiredSentGrabs(
      [
        sent('gone'),
        sent('old', { createdAt: new Date(now.getTime() - STALE_GRAB_MS - 1) }),
        sent('young'),
        sent('noid-old', {
          torrentId: null,
          createdAt: new Date(now.getTime() - STALE_GRAB_MS - 1),
        }),
        sent('noid-young', { torrentId: null }),
      ],
      new Set(['t-old', 't-young']),
      now,
    );
    expect(result).toEqual({ goneIds: ['gone'], staleIds: ['old', 'noid-old'] });
  });

  it('lets gone win over stale — the removal is the sharper verdict', () => {
    const result = selectExpiredSentGrabs(
      [
        sent('both', {
          torrentId: 'absent',
          createdAt: new Date(now.getTime() - STALE_GRAB_MS * 2),
        }),
      ],
      new Set(),
      now,
    );
    expect(result).toEqual({ goneIds: ['both'], staleIds: [] });
  });

  it('counts a grab as stale once the window has fully passed', () => {
    const result = selectExpiredSentGrabs(
      [sent('edge', { createdAt: new Date(now.getTime() - STALE_GRAB_MS) })],
      new Set(['t-edge']),
      now,
    );
    expect(result).toEqual({ goneIds: [], staleIds: ['edge'] });
  });
});

describe('isRetryDue', () => {
  const now = new Date('2026-12-24T00:00:00Z');

  function tracked(overrides: Partial<TrackedImport> = {}): TrackedImport {
    return {
      status: 'failed',
      reason: 'link_failed',
      moduleId: 'tv',
      createdAt: now,
      ...overrides,
    };
  }

  it('retries a failed link on the very next sweep (#639)', () => {
    // The files are placed and the re-run places nothing — it finds them
    // as the duplicates they are and re-links them. A failed link is a
    // state the next sweep repairs, like the root-folder states a setup
    // fixes: no cooldown, no verdict needed — even one recorded this
    // instant.
    expect(isRetryDue(tracked(), new Set(), now)).toBe(true);
    expect(isRetryDue(tracked({ createdAt: new Date(now) }), new Set(), now)).toBe(true);
  });

  it('retries the root-folder states a setup fixes, every sweep', () => {
    expect(isRetryDue(tracked({ reason: 'root_folder_read_only' }), new Set(), now)).toBe(true);
    expect(isRetryDue(tracked({ reason: 'root_folder_unavailable' }), new Set(), now)).toBe(true);
    // no_root_folder waits for the module to have one.
    expect(
      isRetryDue(tracked({ reason: 'no_root_folder', moduleId: 'tv' }), new Set(['tv']), now),
    ).toBe(true);
    expect(
      isRetryDue(tracked({ reason: 'no_root_folder', moduleId: 'tv' }), new Set(), now),
    ).toBe(false);
    expect(
      isRetryDue(tracked({ reason: 'no_root_folder', moduleId: null }), new Set(['tv']), now),
    ).toBe(false);
  });

  it('waits out the io_error window before trying the copy again', () => {
    expect(
      isRetryDue(tracked({ reason: 'io_error' }), new Set(), new Date(now.getTime() + IO_ERROR_RETRY_MS - 1)),
    ).toBe(false);
    expect(
      isRetryDue(tracked({ reason: 'io_error' }), new Set(), new Date(now.getTime() + IO_ERROR_RETRY_MS)),
    ).toBe(true);
  });

  it('never retries an imported torrent or a verdict the setup cannot fix', () => {
    expect(isRetryDue(tracked({ status: 'imported', reason: null }), new Set(), now)).toBe(false);
    expect(isRetryDue(tracked({ reason: 'target_conflict' }), new Set(), now)).toBe(false);
    expect(isRetryDue(tracked({ reason: 'no_files' }), new Set(), now)).toBe(false);
    expect(isRetryDue(tracked({ reason: 'stale' }), new Set(), now)).toBe(false);
  });
});