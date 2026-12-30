import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { MovieLibraryDetailDto, ProgressTitleDto } from '@mediarr/shared';
import { Button } from '../components/Button';
import { ErrorMessage } from '../components/Message';
import { Tabs } from '../components/Tabs';
import { useGetButton } from '../components/GetButton';
import { PlayLink } from '../components/PlayLink';
import { TitleDetails } from '../components/TitleDetails';
import { TitleExtras } from '../components/TitleExtras';
import { markTexts, TitleMarks } from '../components/TitleMarks';
import { TitlePopUp } from '../components/TitlePopUp';
import { WatchlistButton } from '../components/WatchlistButton';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { manageErrorText } from '../lib/error-text';
import { qualityBadgeText } from '../lib/media-helpers';
import { markState, timeLeftText } from '../lib/play-time';
import { useTitleExtras } from '../lib/discover';
import { useTitleProgress } from '../lib/progress';
import { kindText } from '../lib/titles';
import { useFollowGets } from '../lib/wanted-gets';
import { MovieManage } from './MovieManage';

function statusText(
  t: TFunction,
  movie: MovieLibraryDetailDto,
  progress: ProgressTitleDto | undefined,
): string {
  const parts = [movie.filePath === null ? t('movie.noFile') : t('title.inLibrary')];
  const timeLeft = timeLeftText(t, progress);
  if (timeLeft !== null) parts.unshift(timeLeft);
  parts.unshift(...markTexts(t, 'movie', markState(progress)));
  if (movie.tmdbId === null) parts.push(t('title.needsIdentify'));
  if (!movie.monitored) parts.push(t('title.notMonitored'));
  return parts.join(' · ');
}

function fileText(t: TFunction, movie: MovieLibraryDetailDto): string {
  if (movie.filePath === null) return t('movie.noFile');
  const quality = qualityBadgeText(movie.quality);
  return quality === null
    ? t('movie.details.onDisk')
    : t('movie.details.onDiskIn', { quality });
}

/** Starts or stops monitoring the movie's collection. */
function CollectionButton({ id, monitored }: { id: string; monitored: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => api.setMovieCollectionMonitored(id, !monitored),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['movies'] }),
  });
  return (
    <>
      <Button
        aria-disabled={mutation.isPending}
        onClick={mutation.isPending ? undefined : () => mutation.mutate()}
      >
        {monitored ? t('movie.collection.stop') : t('movie.collection.monitor')}
      </Button>
      {mutation.isError && (
        <ErrorMessage className="w-full text-[15px]">
          {manageErrorText(t, mutation.error)}
        </ErrorMessage>
      )}
    </>
  );
}

/** What Mediarr knows about the movie beyond its description. */
function Details({ movie, isAdmin }: { movie: MovieLibraryDetailDto; isAdmin: boolean }) {
  const { t } = useTranslation();
  const rows = [
    { label: t('movie.details.file'), value: fileText(t, movie) },
    { label: t('title.details.profile'), value: movie.qualityProfileName ?? t('title.details.defaultProfile') },
    { label: t('title.details.folder'), value: movie.path },
    { label: t('title.details.match'), value: movie.tmdbId === null ? t('title.needsIdentify') : t('title.details.matched', { id: String(movie.tmdbId) }) },
    {
      label: t('movie.details.collection'),
      value:
        movie.collectionName !== null && movie.collectionMonitored
          ? t('movie.details.collectionMonitored', { name: movie.collectionName })
          : movie.collectionName,
      action: isAdmin && movie.collectionId !== null && (
        <CollectionButton id={movie.collectionId} monitored={movie.collectionMonitored ?? false} />
      ),
    },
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
                <Details movie={movie} isAdmin={isAdmin} />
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
  useFollowGets('movies');
  const get = useGetButton({ module: 'movies', id, name: movie?.title ?? '' }, 'accent');
  const isMissing =
    movie?.filePath === null && movie.mediaItemId === null;

  const hasFile = movie !== undefined && movie.filePath !== null;
  const progress = useTitleProgress('movie', id, movie !== undefined && !isMissing);
  const marks = markState(progress.data);
  // Not before it is known which of the two it says.
  const play = hasFile && !progress.isPending && (
    <PlayLink
      title={{ type: 'movie', id }}
      name={movie.title}
      isStarted={(progress.data?.positionMs ?? null) !== null}
      look="main"
    />
  );

  const extras = useTitleExtras('movie', movie?.tmdbId);

  return (
    <TitlePopUp
      key={id}
      kind={t('kinds.movie')}
      title={
        movie && {
          title: movie.title,
          artwork: movie.backdropUrlLarge,
          poster: movie.posterUrl,
          action: isMissing ? get.button : play,
          actionNote: isMissing && get.note,
          marks: (marks?.hasFile || movie.tmdbId !== null) && (
            <>
              {marks?.hasFile && (
                <TitleMarks title={{ type: 'movie', id }} name={movie.title} state={marks} />
              )}
              {movie.tmdbId !== null && (
                <WatchlistButton title={{ type: 'movie', tmdbId: movie.tmdbId, title: movie.title }} />
              )}
            </>
          ),
          trailerUrl: extras?.trailerUrl,
          status: statusText(t, movie, progress.data),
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
      {extras && <TitleExtras title={extras} />}
    </TitlePopUp>
  );
}
