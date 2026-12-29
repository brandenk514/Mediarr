import { describe, expect, it } from 'vitest';
import type { MusicReleaseGroupRef } from '@mediarr/shared';
import { planAlbumSeeds, type TrackedAlbum } from './album-seeds.js';

const group = (overrides: Partial<MusicReleaseGroupRef> = {}): MusicReleaseGroupRef => ({
  releaseGroupId: 'rg-album',
  title: 'The Bends',
  disambiguation: null,
  primaryType: 'Album',
  firstReleaseYear: 1995,
  firstReleaseDate: null,
  ...overrides,
});
const single = group({ releaseGroupId: 'rg-single', primaryType: 'Single', firstReleaseYear: 1996 });
const owned = (overrides: Partial<TrackedAlbum> = {}): TrackedAlbum => ({
  id: 'owned',
  title: 'The Bends',
  releaseGroupId: null,
  year: 1995,
  ...overrides,
});

describe('planAlbumSeeds', () => {
  it('adds the album, not the single of the same title', () => {
    expect(planAlbumSeeds([], [single, group()])).toEqual({ inserts: [group()], matches: [] });
  });

  it('adds every title of an artist once', () => {
    const other = group({ releaseGroupId: 'rg-2', title: 'Kid A' });
    expect(planAlbumSeeds([], [group(), other]).inserts).toEqual([group(), other]);
  });

  it.each([
    ['its release-group id', owned({ releaseGroupId: 'rg-album' })],
    ['a release id in its place', owned({ releaseGroupId: 'some-release' })],
    ['the title as a path holds it', owned({ title: 'the bends', releaseGroupId: 'x' })],
  ])('leaves alone an album the library holds under %s', (_case, album) => {
    expect(planAlbumSeeds([album], [group(), single])).toEqual({ inserts: [], matches: [] });
  });

  it('recognizes a renamed album by its release-group id', () => {
    const album = owned({ title: 'The Bends (Collectors Edition)', releaseGroupId: 'rg-album' });
    expect(planAlbumSeeds([album], [group()]).inserts).toEqual([]);
  });

  it('gives an owned album its id when the year singles out one release group', () => {
    expect(planAlbumSeeds([owned()], [single, group()])).toEqual({
      inserts: [],
      matches: [{ albumId: 'owned', releaseGroupId: 'rg-album' }],
    });
  });

  it.each([
    ['two release groups fit', [owned({ year: null })], [group(), single]],
    ['the years differ', [owned({ year: 2009 })], [group()]],
    ['two albums share the title', [owned(), owned({ id: 'other' })], [group()]],
  ])('neither adds nor matches when %s', (_case, albums, groups) => {
    expect(planAlbumSeeds(albums, groups)).toEqual({ inserts: [], matches: [] });
  });

  it('skips a title that no path can hold', () => {
    expect(planAlbumSeeds([], [group({ title: '???' })]).inserts).toEqual([]);
  });
});
