import type { TFunction } from 'i18next';
import type { ComponentProps } from 'react';
import type { MusicLibraryAlbumDto } from '@mediarr/shared';
import type { PosterTile } from '../components/PosterTile';
import { titleAddress } from '../lib/titles';

/** How many albums an artist has, and how many of them lack files. */
export function albumCountText(t: TFunction, count: number, missing: number): string {
  const albums = t('music.albumCount', { count });
  return missing === 0 ? albums : `${albums} · ${t('library.missingCount', { count: missing })}`;
}

function filesText(t: TFunction, album: MusicLibraryAlbumDto): string {
  const { trackCount: count, tracksWithFile: withFile, missing } = album;
  if (withFile === 0) return missing ? t('library.missing') : t('library.noFiles');
  return withFile === count
    ? t('album.tracks.count', { count })
    : t('album.details.filesOf', { withFile, count });
}

/** An album's tile, on the page of its artist or, with `artist`, among those of others. */
export function albumTile(
  t: TFunction,
  album: MusicLibraryAlbumDto,
  artist?: string,
): ComponentProps<typeof PosterTile> {
  const parts = [artist ?? album.year?.toString(), filesText(t, album)];
  if (!album.monitored) parts.push(t('title.notMonitored'));
  return {
    kind: 'album',
    shape: 'square',
    title: album.title,
    artwork: album.artworkUrl,
    to: titleAddress('album', album.id),
    caption: parts.filter((part) => part !== undefined).join(' · '),
    captionTone: album.missing ? 'problem' : 'plain',
    dimmed: album.tracksWithFile === 0,
  };
}
