import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { grabErrorText, type GrabErrorLabels } from './grab-helpers';

/**
 * The grab error text (#29/#145, resolution verdicts #252): every code a
 * user can act on gets its own sentence, and the resolution verdicts must
 * not fall into the download-client fallback — the client is never reached
 * when resolution fails.
 */

const LABELS: GrabErrorLabels = { module: 'TV', scope: 'series' };

describe('grabErrorText', () => {
  it('maps the actionable codes to specific sentences', () => {
    expect(
      grabErrorText(new ApiError(400, { error: 'not_grabbable' }), LABELS),
    ).toContain('pushed to a download client');
    expect(
      grabErrorText(new ApiError(400, { error: 'no_default_client' }), LABELS),
    ).toContain('No default download client for TV');
    expect(
      grabErrorText(new ApiError(400, { error: 'not_found' }), LABELS),
    ).toContain('The series or download client no longer exists.');
  });

  it('describes the resolution verdicts (#252) instead of the client fallback', () => {
    const unresolved = grabErrorText(
      new ApiError(502, { error: 'link_unresolved' }),
      LABELS,
    );
    expect(unresolved).toContain('detail page');
    expect(unresolved).not.toContain('download client');
    const solver = grabErrorText(
      new ApiError(503, { error: 'solver_unreachable' }),
      LABELS,
    );
    expect(solver).toContain('Cloudflare solver');
    expect(solver).not.toContain('download client');
  });

  it('blames the indexer, not the client or the release, when the site is unavailable', () => {
    const text = grabErrorText(new ApiError(503, { error: 'indexer_unavailable' }), LABELS);
    expect(text).toContain('indexer’s site');
    expect(text).not.toContain('download client');
  });

  it('keeps the download-client sentence for the client\'s own 502s', () => {
    // #284's refusal: the client was reached and said no.
    expect(
      grabErrorText(new ApiError(502, { error: 'add_rejected' }), LABELS),
    ).toContain('download client');
  });

  it('falls back to the status sentence for unknown codes', () => {
    expect(grabErrorText(new ApiError(500, { error: 'something_new' }), LABELS)).toBe(
      'Request failed (HTTP 500).',
    );
    expect(grabErrorText(new Error('not an ApiError'), LABELS)).toBe('Something went wrong.');
  });
});