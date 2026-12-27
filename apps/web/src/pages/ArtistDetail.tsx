import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { MusicLibraryDetailDto } from '@mediarr/shared';
import { CreatorPage, type Creator } from '../components/CreatorPage';
import { api } from '../lib/api';
import { albumCountText, albumTile } from './music-tiles';

function artistCreator(t: TFunction, { artist, albums }: MusicLibraryDetailDto): Creator {
  return {
    name: artist.name,
    picture: artist.artworkUrl,
    monitored: artist.monitored,
    countText: albumCountText(t, albums.length, albums.filter(({ missing }) => missing).length),
    titles: albums.map((album) => ({ id: album.id, ...albumTile(t, album) })),
    details: [
      { label: t('title.details.folder'), value: artist.path },
      { label: t('album.details.musicBrainz'), value: artist.artistMbid },
    ],
    saveMonitored: (monitored) => api.setArtistMonitored(artist.id, monitored),
    profile: {
      profileId: artist.qualityProfileId,
      queryKey: 'music-quality-profiles',
      load: api.musicQualityProfiles,
      save: (profileId) => api.setArtistQualityProfile(artist.id, profileId),
    },
    releases: {
      hint: t('releases.hints.music', { query: artist.name }),
      search: (q) => api.musicReleasesSearch(q),
      grabElsewhere: t('artist.grab'),
    },
  };
}

/** The page of one artist, at /music/artists/:id (#594). */
export default function ArtistDetail() {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = useQuery({
    queryKey: ['music', 'library', id],
    queryFn: () => api.musicArtistDetail(id),
  });
  return (
    <CreatorPage
      key={id}
      library={{ to: '/music', label: t('artist.back'), children: t('music.title') }}
      kind={t('kinds.artist')}
      creator={query.data && artistCreator(t, query.data)}
      query={query}
      loadingText={t('artist.loading')}
      errorText={t('artist.error')}
      queryKey={['music']}
      profileNote={t('artist.profileNote')}
      empty={t('artist.empty')}
    />
  );
}
