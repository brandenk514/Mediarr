import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { MusicAlbumDetailDto, ProgressTitleDto } from '@mediarr/shared';
import { Tabs } from '../components/Tabs';
import { ListenButton } from '../components/ListenButton';
import { useGetButton } from '../components/GetButton';
import { TitleDetails } from '../components/TitleDetails';
import { markTexts, TitleMarks } from '../components/TitleMarks';
import { TitlePopUp } from '../components/TitlePopUp';
import { api } from '../lib/api';
import { albumList, useAudio } from '../lib/audio';
import { useAuth } from '../lib/auth';
import { markState } from '../lib/play-time';
import { useTitleProgress } from '../lib/progress';
import { titleAddress } from '../lib/titles';
import { useFollowGets } from '../lib/wanted-gets';
import { AlbumManage } from './AlbumManage';
import { AlbumTracks } from './AlbumTracks';

const withFile = ({ tracks }: MusicAlbumDetailDto) =>
  tracks.filter(({ filePath }) => filePath !== null).length;

function statusText(
  t: TFunction,
  detail: MusicAlbumDetailDto,
  progress: ProgressTitleDto | undefined,
): string {
  const files = withFile(detail);
  const without = detail.tracks.length - files;
  const parts = [files === 0 ? t('album.noFiles') : t('title.inLibrary')];
  if (files > 0 && without > 0) parts.push(t('album.withoutFile', { count: without }));
  if (!detail.album.monitored) parts.push(t('title.notMonitored'));
  parts.unshift(...markTexts(t, 'album', markState(progress)));
  return parts.join(' · ');
}

/** What Mediarr knows about the album beyond its tracks. */
function Details({ detail }: { detail: MusicAlbumDetailDto }) {
  const { t } = useTranslation();
  const { album, tracks, qualityProfileName } = detail;
  const profile = qualityProfileName ?? t('title.details.defaultProfile');
  return (
    <TitleDetails
      rows={[
        {
          label: t('album.details.files'),
          value: t('album.details.filesOf', { withFile: withFile(detail), count: tracks.length }),
        },
        { label: t('title.details.profile'), value: t('album.details.profileFrom', { profile }) },
        { label: t('album.details.musicBrainz'), value: album.releaseMbid },
      ]}
    />
  );
}

/** Tracks, and Manage for admins or Details for everyone else. */
function AlbumTabs({ detail }: { detail: MusicAlbumDetailDto }) {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const audio = useAudio();
  const [tab, setTab] = useState<'tracks' | 'manage'>('tracks');
  return (
    <Tabs
      label={detail.album.title}
      value={tab}
      onChange={setTab}
      tabs={[
        {
          id: 'tracks',
          label: t('album.tracks.title'),
          content: (
            <AlbumTracks
              tracks={detail.tracks}
              onPlay={(trackId) => {
                const list = albumList(t, detail);
                audio?.player.start(list, list.items.findIndex(({ title }) => title.id === trackId));
              }}
            />
          ),
        },
        {
          id: 'manage',
          label: isAdmin ? t('title.manage') : t('title.details.title'),
          // A look at the tracks must not lose a release search.
          keepsState: true,
          content: (
            <div className="space-y-8">
              <AlbumManage detail={detail} isAdmin={isAdmin}>
                <Details detail={detail} />
              </AlbumManage>
            </div>
          ),
        },
      ]}
    />
  );
}

/** The pop-up of one album, at /music/albums/:id (#591). */
export default function AlbumDetail({ onUnknown }: { onUnknown: () => void }) {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const query = useQuery({
    queryKey: ['music', 'albums', id],
    queryFn: () => api.musicAlbumDetail(id),
  });
  const detail = query.data;
  const progress = useTitleProgress('album', id);
  const marks = markState(progress.data);
  useFollowGets('music');
  const get = useGetButton({ module: 'music', id, name: detail?.album.title ?? '' }, 'accent');
  const isMissing =
    detail?.album.mediaItemId === null && withFile(detail) < Math.max(1, detail.tracks.length);

  return (
    <TitlePopUp
      key={id}
      kind={t('kinds.album')}
      title={
        detail && {
          title: detail.album.title,
          cover: detail.album.artworkUrl,
          shape: 'square',
          action: (
            <>
              {detail.tracks.some(({ canPlay }) => canPlay) && (
                <ListenButton list={albumList(t, detail)} />
              )}
              {isMissing && get.button}
            </>
          ),
          actionNote: isMissing && get.note,
          marks: marks?.hasFile && (
            <TitleMarks
              title={{ type: 'album', id }}
              name={detail.album.title}
              state={marks}
            />
          ),
          status: statusText(t, detail, progress.data),
          overview: null,
          facts: [
            detail.artistName,
            detail.album.year === null
              ? t('kinds.album')
              : t('kinds.albumFrom', { year: detail.album.year }),
            t('album.tracks.count', { count: detail.tracks.length }),
          ],
          creator: {
            name: detail.artistName,
            to: titleAddress('artist', detail.album.artistId),
          },
        }
      }
      query={query}
      loadingText={t('album.loading')}
      errorText={t('album.error')}
      onUnknown={onUnknown}
    >
      {detail && <AlbumTabs detail={detail} />}
    </TitlePopUp>
  );
}
