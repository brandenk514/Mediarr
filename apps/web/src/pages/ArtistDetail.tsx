import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { MusicAlbumDto, MusicLibraryDetailDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ArtworkImage } from '../components/ArtworkImage';
import { manageErrorText } from '../lib/error-text';
import { ReleaseSearchPanel } from './ReleaseSearchPanel';
import { DetailHeader, DetailStatus } from '../components/DetailPage';
import { ControlRow, MonitoredSwitch, QualityProfileSelect } from '../components/ManagementControls';
import { ErrorMessage } from '../components/Message';
import { MonitoredDot } from '../components/StatusDot';
import { BackToList } from '../components/ListLink';
import { TitleLink } from '../components/TitleLink';
import { usePageTitle } from '../lib/page-title';

/**
 * Artist detail page (issue #42): the header and the management flows the
 * music module needs — the artist-level monitored toggle and the
 * quality-profile picker for admins (Lidarr assigns profiles per artist,
 * #41). Music has no manual-identify flow: MBID matching happens during
 * library import (#160), so there is no identify button here. Release
 * search is the shared panel (#140) over the music endpoint.
 */
export default function ArtistDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const detail = useQuery({
    queryKey: ['music', 'library', id],
    queryFn: () => api.musicArtistDetail(id ?? ''),
    enabled: id !== undefined,
  });
  usePageTitle(detail.data?.artist.name ?? 'Artist');

  return (
    <div className="space-y-8">
      <BackToList to="/music">Back to music</BackToList>

      <DetailStatus query={detail} noun="artist" />

      {detail.data && <ArtistDetailBody detail={detail.data} isAdmin={user?.role === 'admin'} />}
    </div>
  );
}

/**
 * The loaded page. Mounts only with data in hand, so every hook below runs
 * unconditionally and the DTO is a plain prop — the same posture as the
 * movie detail body (#38).
 */
function ArtistDetailBody({
  detail,
  isAdmin,
}: {
  detail: MusicLibraryDetailDto;
  isAdmin: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  function invalidateMusic() {
    // The grid and the detail share the ['music', 'library'] prefix — one
    // invalidation refreshes both (the monitored dot vanishes from the grid).
    return queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
  }

  const showError = (error: unknown) =>
    setActionError(error === null ? null : manageErrorText(t, error));

  return (
    <>
      <DetailHeader
        title={detail.artist.name}
        monitored={detail.artist.monitored}
        badges={<MonitoredDot monitored={detail.artist.monitored} />}
        artwork={
          <ArtworkImage
            src={detail.artist.artworkUrl}
            name={detail.artist.name}
            fallbackClassName="flex aspect-square items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
            imageClassName="aspect-square w-full object-cover"
          />
        }
      >
        <p className="text-sm text-zinc-500">
          {detail.albums.length} album{detail.albums.length === 1 ? '' : 's'}
        </p>
        {detail.artist.artistMbid !== null && (
          <p className="font-mono text-xs text-zinc-600 wrap-anywhere">MBID {detail.artist.artistMbid}</p>
        )}
        {detail.artist.path !== null && (
          <p className="font-mono text-xs text-zinc-600 wrap-anywhere">{detail.artist.path}</p>
        )}

        {isAdmin && (
          <ControlRow>
            <QualityProfileSelect
              profileId={detail.artist.qualityProfileId}
              queryKey="music-quality-profiles"
              load={api.musicQualityProfiles}
              save={(profileId) => api.setArtistQualityProfile(detail.artist.id, profileId)}
              onSaved={invalidateMusic}
              onError={showError}
            />
            <MonitoredSwitch
              monitored={detail.artist.monitored}
              save={(monitored) => api.setArtistMonitored(detail.artist.id, monitored)}
              onSaved={invalidateMusic}
              onError={showError}
            />
          </ControlRow>
        )}

        {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}
      </DetailHeader>

      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Albums</h2>
          <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
            {detail.albums.length}
          </span>
        </div>
        {detail.albums.length === 0 ? (
          <p className="text-sm text-zinc-500">
            No albums tracked yet — import the music library to fill this artist in.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {detail.albums.map((album) => (
              <AlbumRow key={album.id} album={album} />
            ))}
          </ul>
        )}
      </section>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <ReleaseSearchPanel
          initialQuery={detail.artist.name}
          hint={t('releases.hints.music', { query: detail.artist.name })}
          search={(q) => api.musicReleasesSearch(q)}
        />
      </div>
    </>
  );
}

/**
 * One album row (#42): title + year linking to the album detail, plus the
 * monitored dot. Unmonitored albums dim like the artist card does.
 */
function AlbumRow({ album }: { album: MusicAlbumDto }) {
  return (
    <li className={`flex items-baseline gap-3 py-2.5 text-sm ${album.monitored ? '' : 'opacity-60'}`}>
      <TitleLink
        to={`/music/albums/${album.id}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {album.title}
      </TitleLink>
      {album.year !== null && <span className="shrink-0 font-mono text-xs text-zinc-500">{album.year}</span>}
      <MonitoredDot monitored={album.monitored} />
    </li>
  );
}
