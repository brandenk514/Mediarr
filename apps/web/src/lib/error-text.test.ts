import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { grabErrorText, manageErrorText, releaseSearchErrorText } from './error-text';
import i18n from './i18n';

const { t } = i18n;

const failed = (status: number, error?: string) =>
  new ApiError(status, error === undefined ? null : { error });

describe('manageErrorText', () => {
  it.each([
    [409, 'tmdb_id_conflict', /already has that match/],
    [409, 'already_matched', /match changed/],
    [409, 'match_changed', /match changed/],
    [503, 'provider_not_configured', /TMDB is not set up/],
    [400, 'unknown_profile', /profile no longer exists/],
    [404, 'unknown_profile', /profile no longer exists/],
    [404, 'album_not_found', /no longer in your library/],
  ])('explains %i %s', (status, code, text) => {
    expect(manageErrorText(t, failed(status, code))).toMatch(text);
  });
});

describe('releaseSearchErrorText', () => {
  it.each([
    [400, 'invalid_query', /1 to 200 characters/],
    [503, 'indexer_search_unavailable', /no indexers/],
  ])('explains %i %s', (status, code, text) => {
    expect(releaseSearchErrorText(t, failed(status, code))).toMatch(text);
  });
});

describe('grabErrorText', () => {
  it.each([
    [400, 'not_grabbable', /Only magnet and \.torrent links can/],
    [400, 'no_default_client', /No download client is chosen/],
    [404, 'not_found', /no longer exists/],
    [502, 'add_rejected', /download client didn’t accept/],
    [502, undefined, /download client didn’t accept/],
  ])('explains %i %s', (status, code, text) => {
    expect(grabErrorText(t, failed(status, code))).toMatch(text);
  });

  it.each([
    [502, 'link_unresolved', /no download link/],
    [503, 'solver_unreachable', /Cloudflare solver/],
    [503, 'indexer_unavailable', /indexer’s site/],
  ])('does not blame the download client for %i %s, which was never reached (#252)', (status, code, text) => {
    const message = grabErrorText(t, failed(status, code));
    expect(message).toMatch(text);
    expect(message).not.toMatch(/download client/);
  });
});

it.each([manageErrorText, releaseSearchErrorText, grabErrorText])(
  'has words for everything else',
  (errorText) => {
    expect(errorText(t, failed(500, 'something_new'))).toBe('Request failed (HTTP 500).');
    expect(errorText(t, new Error('boom'))).toBe('Something went wrong.');
  },
);
