import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { MusicAlbumListItemDto, MusicWantedTrackDto } from '@mediarr/shared';
import { LibraryHeader } from '../components/LibraryHeader';
import { useListState } from '../components/ListLink';
import { TileLibrary } from '../components/TileLibrary';
import { WantedLists } from '../components/WantedLists';
import { api } from '../lib/api';
import { useViewParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';
import { titleAddress } from '../lib/titles';
import { musicFormatLabel, musicQualityBadgeText } from './music-helpers';
import { albumCountText, albumTile } from './music-tiles';

function Artists() {
  const { t } = useTranslation();
  const listState = useListState();
  return (
    <TileLibrary
      searchLabel={t('music.searchArtists')}
      queryKey={['music', 'library']}
      load={async (query) => {
        const { artists, total } = await api.musicLibrary(query);
        return { rows: artists, total };
      }}
      pagerLabel={t('music.artistPages')}
      error={t('music.artistsError')}
      loading={t('music.loadingArtists')}
      empty={t('music.noArtists')}
      tile={(artist) => {
        const albums = albumCountText(t, artist.albumCount, artist.missingCount);
        return {
          kind: 'artist',
          shape: 'round',
          title: artist.name,
          artwork: artist.artworkUrl,
          to: titleAddress('artist', artist.id),
          state: listState,
          caption: artist.monitored ? albums : `${albums} · ${t('title.notMonitored')}`,
        };
      }}
    />
  );
}

function Albums() {
  const { t } = useTranslation();
  return (
    <TileLibrary
      searchLabel={t('music.searchAlbums')}
      queryKey={['music', 'albums']}
      load={async (query) => {
        const { albums, total } = await api.musicAlbums(query);
        return { rows: albums, total };
      }}
      pagerLabel={t('music.albumPages')}
      error={t('music.albumsError')}
      loading={t('music.loadingAlbums')}
      empty={t('music.noAlbums')}
      tile={(album) => albumTile(t, album, album.artistName)}
    />
  );
}

function missingText(t: TFunction, album: MusicAlbumListItemDto): string {
  const { artistName: artist, trackCount: count, tracksWithFile: withFile } = album;
  if (count === 0) return artist;
  return withFile === 0
    ? t('music.missingAlbum', { artist, count })
    : t('music.missingTracks', { artist, count, without: count - withFile });
}

function upgradeText(t: TFunction, track: MusicWantedTrackDto): string {
  const values = {
    artist: track.artistName,
    album: track.albumTitle,
    disc: track.discNumber,
    track: track.trackNumber,
    current: musicQualityBadgeText(track.quality),
    preferred: musicFormatLabel(track.preferredQuality.format),
  };
  if (track.trackNumber === null) return t('music.upgrade', values);
  return track.discNumber > 1 ? t('music.upgradeOnDisc', values) : t('music.upgradeTrack', values);
}

/** Albums that lack files, and tracks whose file could be better. */
function Wanted() {
  const { t } = useTranslation();
  return (
    <WantedLists
      module="music"
      missing={{
        queryKey: ['music', 'wanted', 'missing'],
        load: async (query) => {
          const { albums, total } = await api.musicMissing(query);
          return { rows: albums, total };
        },
        error: t('music.missingError'),
        // The list leaves these albums out, even when some of their tracks have no file.
        empty: t('music.nothingMissing'),
        titleId: (album) => album.id,
        row: (album) => ({
          title: album.title,
          detail: missingText(t, album),
          to: titleAddress('album', album.id),
          shape: 'square',
          artwork: album.artworkUrl,
          artworkName: album.title,
        }),
      }}
      upgrades={{
        queryKey: ['music', 'wanted', 'upgrades'],
        load: async (query) => {
          const { upgradeCandidates, upgradeCandidatesTotal } = await api.musicWanted(query);
          return { rows: upgradeCandidates, total: upgradeCandidatesTotal };
        },
        error: t('music.upgradesError'),
        titleId: (track) => track.albumId,
        row: (track) => ({
          title: track.title ?? t('album.tracks.unknown'),
          detail: upgradeText(t, track),
          to: titleAddress('album', track.albumId),
          shape: 'square',
          artwork: track.albumArtworkUrl,
          artworkName: track.albumTitle,
        }),
      }}
    />
  );
}

/** The artists and albums in the library, and what is still wanted for them (#594). */
export default function Music() {
  const { t } = useTranslation();
  usePageTitle(t('music.title'));
  const [view, setView] = useViewParam(['artists', 'albums', 'wanted']);
  return (
    <div className="space-y-6 pt-6">
      <LibraryHeader
        title={t('music.title')}
        label={t('music.view')}
        views={[
          { id: 'artists', label: t('music.artists') },
          { id: 'albums', label: t('music.albums') },
          { id: 'wanted', label: t('library.wanted') },
        ]}
        value={view}
        onChange={setView}
      />
      {view === 'artists' && <Artists />}
      {view === 'albums' && <Albums />}
      {view === 'wanted' && <Wanted />}
    </div>
  );
}
