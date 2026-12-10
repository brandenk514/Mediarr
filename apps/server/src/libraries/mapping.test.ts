import { describe, expect, it } from 'vitest';
import { ROOT_FOLDER_MODULE } from '@mediarr/shared';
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

  it('only produces module ids that root folders can own', () => {
    // Issue #22: every mapped module must be assignable a root folder, or a
    // synced library could never be mapped to where its content lives.
    const allowed = new Set<string>(ROOT_FOLDER_MODULE.options);
    for (const serverType of ['plex', 'jellyfin'] as const) {
      // Probe the documented content types of each walker rather than
      // enumerating keys — the maps are module-private by design.
      const contentTypes =
        serverType === 'plex'
          ? ['movie', 'show', 'artist', 'photo', 'home']
          : ['movies', 'tvshows', 'music', 'musicartists', 'musicvideos', 'books'];
      for (const contentType of contentTypes) {
        const moduleId = mapContentTypeToModule(serverType, contentType);
        // Either the type maps to no module (skipped by sync) or to a module
        // that root folders can own — never to something outside the set.
        expect(moduleId === null || allowed.has(moduleId)).toBe(true);
      }
    }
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