import type { MediaServerType } from '@mediarr/shared';

/**
 * Maps raw media-server content types to Mediarr module ids. Types with no
 * module (photos, home videos, boxsets, playlists, ...) map to null and are
 * skipped by the sync engine. Maps are used instead of object literals so a
 * crafted content type like "constructor" cannot reach Object.prototype.
 */
const PLEX_CONTENT_TO_MODULE = new Map<string, string | null>([
  ['movie', 'movies'],
  ['show', 'tv'],
  ['artist', 'music'],
  ['photo', null],
  ['home', null],
]);

const JELLYFIN_CONTENT_TO_MODULE = new Map<string, string | null>([
  ['movies', 'movies'],
  ['tvshows', 'tv'],
  ['music', 'music'],
  ['musicartists', 'music'],
  ['musicvideos', 'music'],
  ['books', 'books'],
  ['boxsets', null],
  ['photos', null],
  ['homevideos', null],
  ['playlists', null],
  ['livstv', null],
]);

export function mapContentTypeToModule(
  serverType: MediaServerType,
  contentType: string,
): string | null {
  const table = serverType === 'plex' ? PLEX_CONTENT_TO_MODULE : JELLYFIN_CONTENT_TO_MODULE;
  return table.get(contentType) ?? null;
}