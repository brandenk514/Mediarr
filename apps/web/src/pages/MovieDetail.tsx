import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { MovieLibraryDetailDto } from '@mediarr/shared';
import { Tabs } from '../components/Tabs';
import { TitleDetails } from '../components/TitleDetails';
import { TitlePopUp } from '../components/TitlePopUp';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { qualityBadgeText } from '../lib/media-helpers';
import { kindText } from '../lib/titles';
import { MovieManage } from './MovieManage';

function statusText(t: TFunction, movie: MovieLibraryDetailDto): string {
  const parts = [movie.filePath === null ? t('movie.noFile') : t('title.inLibrary')];
  if (movie.tmdbId === null) parts.push(t('title.needsIdentify'));
  if (!movie.monitored) parts.push(t('title.notMonitored'));
  return parts.join(' · ');
}

/** What Mediarr knows about the movie beyond its description. */
function Details({ movie }: { movie: MovieLibraryDetailDto }) {
  const { t } = useTranslation();
  const rows = [
    { label: t('movie.details.file'), value: movie.filePath === null ? t('movie.noFile') : t('movie.details.onDisk') },
    { label: t('title.details.profile'), value: movie.qualityProfileName ?? t('title.details.defaultProfile') },
    { label: t('title.details.folder'), value: movie.path },
    { label: t('title.details.match'), value: movie.tmdbId === null ? t('title.needsIdentify') : t('title.details.matched') },
    { label: t('movie.details.collection'), value: movie.collectionName },
  ];
  return <TitleDetails rows={rows} />;
}

/** The one tab a movie has so far: Manage for admins, Details for everyone else. */
function MovieTabs({ movie }: { movie: MovieLibraryDetailDto }) {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  return (
    <Tabs
      label={movie.title}
      value="manage"
      onChange={() => {}}
      tabs={[
        {
          id: 'manage',
          label: isAdmin ? t('title.manage') : t('title.details.title'),
          content: (
            <div className="space-y-8">
              <MovieManage detail={movie} isAdmin={isAdmin}>
                <Details movie={movie} />
              </MovieManage>
            </div>
          ),
        },
      ]}
    />
  );
}

/** The pop-up of one movie, at /movies/:id (#589). */
export default function MovieDetail({ onUnknown }: { onUnknown: () => void }) {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const detail = useQuery({
    queryKey: ['movies', 'library', id],
    queryFn: () => api.movieLibraryDetail(id),
  });
  const movie = detail.data;

  return (
    <TitlePopUp
      key={id}
      kind={t('kinds.movie')}
      title={
        movie && {
          title: movie.title,
          artwork: movie.backdropUrlLarge,
          poster: movie.posterUrl,
          status: statusText(t, movie),
          overview: movie.overview,
          facts: [
            kindText(t, 'movie', movie.year),
            qualityBadgeText(movie.quality),
            movie.collectionName,
          ],
        }
      }
      query={detail}
      loadingText={t('movie.loading')}
      errorText={t('movie.error')}
      onUnknown={onUnknown}
    >
      {movie && <MovieTabs movie={movie} />}
    </TitlePopUp>
  );
}
