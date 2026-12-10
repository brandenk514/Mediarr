import { describe, expect, it } from 'vitest';
import {
  apiErrorText,
  healthText,
  rootFolderErrorText,
  syncErrorText,
  testResultText,
  userErrorText,
} from './Settings';
import { ApiError } from '../lib/api';

function apiError(status: number, code: string): ApiError {
  return new ApiError(status, { error: code });
}

describe('apiErrorText', () => {
  it('maps known credential and request codes', () => {
    expect(apiErrorText(apiError(422, 'credential_required'))).toContain('A credential is required');
    expect(apiErrorText(apiError(422, 'invalid_credentials'))).toBe(
      'The media server rejected those credentials.',
    );
    expect(apiErrorText(apiError(422, 'credential_key_required'))).toContain('CREDENTIAL_KEY');
    expect(apiErrorText(apiError(400, 'invalid_request'))).toContain('plain http(s) address');
  });

  it('falls back to the HTTP status for unknown codes', () => {
    expect(apiErrorText(apiError(500, 'something_else'))).toBe('Request failed (HTTP 500).');
  });

  it('falls back for non-ApiError values', () => {
    expect(apiErrorText(new Error('boom'))).toBe('Something went wrong.');
    expect(apiErrorText(null)).toBe('Something went wrong.');
  });
});

describe('syncErrorText', () => {
  it('maps static sync reason codes', () => {
    expect(syncErrorText('not_found')).toBe('The library or its media server no longer exists.');
    expect(syncErrorText('malformed_payload')).toContain('unexpected payload');
    expect(syncErrorText('credential_key_required')).toContain('CREDENTIAL_KEY');
  });

  it('delegates probe-style codes to the probe mapper', () => {
    expect(syncErrorText('timeout')).toBe('The server did not respond in time.');
    expect(syncErrorText('unexpected_status_503')).toBe('The server returned HTTP 503.');
  });

  it('falls back for null', () => {
    expect(syncErrorText(null)).toBe('Connection failed.');
  });
});

describe('userErrorText', () => {
  it('maps user-management codes', () => {
    expect(userErrorText(apiError(422, 'invalid_credentials'))).toBe(
      'Your current password is incorrect.',
    );
    expect(userErrorText(apiError(409, 'username_conflict'))).toContain('already taken');
    expect(userErrorText(apiError(409, 'last_admin'))).toContain('last admin');
    expect(userErrorText(apiError(409, 'cannot_delete_self'))).toContain('your own account');
    expect(userErrorText(apiError(404, 'not_found'))).toContain('no longer exists');
  });

  it('falls back for unknown codes and non-errors', () => {
    expect(userErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(userErrorText('nope')).toBe('Something went wrong.');
  });
});

describe('rootFolderErrorText', () => {
  it('maps root-folder codes', () => {
    expect(rootFolderErrorText(apiError(422, 'invalid_path'))).toContain('absolute');
    expect(rootFolderErrorText(apiError(409, 'path_conflict'))).toContain('exact path');
    expect(rootFolderErrorText(apiError(409, 'path_overlap'))).toContain('overlaps');
  });

  it('falls back for unknown codes and non-errors', () => {
    expect(rootFolderErrorText(apiError(500, 'weird'))).toBe('Request failed (HTTP 500).');
    expect(rootFolderErrorText(undefined)).toBe('Something went wrong.');
  });
});

describe('testResultText', () => {
  it('describes a successful connection', () => {
    expect(
      testResultText({ ok: true, serverName: 'My Plex', version: '1.41.3' }),
    ).toBe('Connected — My Plex · 1.41.3');
    expect(testResultText({ ok: true })).toBe('Connected');
  });

  it('describes a failed connection via probe codes', () => {
    expect(testResultText({ ok: false, message: 'unauthorized' })).toBe(
      'Rejected: the token or credentials are not valid.',
    );
    expect(testResultText({ ok: false, message: 'unexpected_status_401' })).toBe(
      'The server returned HTTP 401.',
    );
    expect(testResultText({ ok: false })).toBe('Connection failed.');
  });
});

describe('healthText', () => {
  it('describes an unhealthy server', () => {
    expect(
      healthText({ ok: false, message: 'unreachable', checkedAt: '2026-12-09T00:00:00.000Z' }),
    ).toBe('Unhealthy — Could not reach the server.');
  });

  it('describes a healthy server with name, version, and check time', () => {
    const text = healthText({
      ok: true,
      serverName: 'My Plex',
      version: '1.41.3',
      checkedAt: '2026-12-09T00:00:00.000Z',
    });
    expect(text).toMatch(/^Healthy — My Plex · 1\.41\.3 · checked .+/);
  });
});