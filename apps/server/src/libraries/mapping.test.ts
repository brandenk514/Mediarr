import { describe, expect, it } from 'vitest';
import { mapContentTypeToModule } from './mapping.js';

describe('mapContentTypeToModule', () => {
  it('maps Plex section types', () => {
    expect(mapContentTypeToModule('plex', 'movie')).toBe('movies');
    expect(mapContentTypeToModule('plex', 'show')).toBe('tv');
    expect(mapContentTypeToModule('plex', 'artist')).toBe('music');
  });

  it('maps Jellyfin collection types', () => {
    expect(mapContentTypeToModule('jellyfin', 'movies')).toBe('movies');
    expect(mapContentTypeToModule('jellyfin', 'tvshows')).toBe('tv');
    expect(mapContentTypeToModule('jellyfin', 'music')).toBe('music');
    expect(mapContentTypeToModule('jellyfin', 'musicartists')).toBe('music');
    expect(mapContentTypeToModule('jellyfin', 'musicvideos')).toBe('music');
    expect(mapContentTypeToModule('jellyfin', 'books')).toBe('books');
  });

  it('maps non-module content types to null', () => {
    expect(mapContentTypeToModule('plex', 'photo')).toBeNull();
    expect(mapContentTypeToModule('plex', 'home')).toBeNull();
    expect(mapContentTypeToModule('jellyfin', 'boxsets')).toBeNull();
    expect(mapContentTypeToModule('jellyfin', 'photos')).toBeNull();
    expect(mapContentTypeToModule('jellyfin', 'playlists')).toBeNull();
  });

  it('maps unknown content types to null, including prototype names', () => {
    expect(mapContentTypeToModule('plex', 'livestream')).toBeNull();
    expect(mapContentTypeToModule('jellyfin', 'unknown-type')).toBeNull();
    // Map-backed tables must not leak Object.prototype members.
    expect(mapContentTypeToModule('plex', 'constructor')).toBeNull();
    expect(mapContentTypeToModule('plex', '__proto__')).toBeNull();
    expect(mapContentTypeToModule('plex', 'toString')).toBeNull();
  });
});