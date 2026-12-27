import type { MusicArtistDto, MusicWantedTrackDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { ArtworkImage } from '../components/ArtworkImage';
import { musicQualityBadgeText, wantedTrackLabel } from './music-helpers';
import { ListLink } from '../components/ListLink';
import { TitleLink } from '../components/TitleLink';
import { ListSearch } from '../components/ListSearch';
import { PagedRows } from '../components/PagedRows';
import { MonitoredDot } from '../components/StatusDot';
import { useViewParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';
import { GRID_PAGE_SIZE, ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';

/**
 * Music page (issue #42): the tracked artist library renders as the same
 * Seerr-style grid the TV and movies pages use (#124/#38), and the wanted
 * view (#41) — upgrade candidates below their artist's profile cutoff —
 * stays reachable behind the toggle. Artist cards show media-server
 * artwork when the row is linked to an item that carries one (#172) and
 * the initial tile otherwise. Cards link to the /music/artists/:id
 * detail route.
 */

export default function Music() {
  usePageTitle('Music');
  const [view, setView] = useViewParam(['library', 'wanted']);

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Music</h1>
          <p className="text-sm text-zinc-400">
            {view === 'library' ? 'Your tracked music library' : 'Tracks below their profile cutoff'}
          </p>
        </div>
        <div
          className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1"
          role="group"
          aria-label="Music view"
        >
          <button
            onClick={() => setView('library')}
            aria-pressed={view === 'library'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'library'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Library
          </button>
          <button
            onClick={() => setView('wanted')}
            aria-pressed={view === 'wanted'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'wanted'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Wanted
          </button>
        </div>
      </header>

      {view === 'library' ? <MusicLibrary /> : <WantedList />}
    </div>
  );
}

/** The artist grid (#42): one card per tracked artist. */
function MusicLibrary() {
  const library = usePagedList({
    queryKey: ['music', 'library'],
    load: async (query) => {
      const { artists, total } = await api.musicLibrary(query);
      return { rows: artists, total };
    },
    pageSize: GRID_PAGE_SIZE,
  });

  return (
    <section className="space-y-4">
      <ListSearch label="Search artists" />
      <PagedRows
        list={library}
        pagerLabel="Artist pages"
        error="Could not load your music library."
        loading="Loading artists…"
        empty="No artists tracked yet."
      >
        {(rows) => (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {rows.map((artist) => (
              <ArtistCard key={artist.id} artist={artist} />
            ))}
          </div>
        )}
      </PagedRows>
    </section>
  );
}

/**
 * One library card: media-server artwork when the DTO carries an artwork
 * URL (#172), the initial tile otherwise; plus the artist name and the
 * monitored dot. Unmonitored artists dim — the monitoring state renders
 * per card like the movie grid (#38).
 */
function ArtistCard({ artist }: { artist: MusicArtistDto }) {
  return (
    <ListLink
      to={`/music/artists/${artist.id}`}
      className="group rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-500"
    >
      <div
        className={`aspect-square overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 ${
          artist.monitored ? '' : 'opacity-60'
        }`}
      >
        <ArtworkImage
          src={artist.artworkUrl}
          name={artist.name}
          fallbackClassName="flex h-full w-full items-center justify-center bg-zinc-800/60 text-4xl font-bold text-zinc-600"
        />
      </div>
      <div className="mt-2 space-y-1.5">
        <p className="truncate text-sm font-medium text-zinc-200" title={artist.name}>
          {artist.name}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
          <MonitoredDot monitored={artist.monitored} />
        </div>
      </div>
    </ListLink>
  );
}

/**
 * The wanted view (#41/#42): upgrade candidates only — music has no
 * "missing" half (monitored albums with no file), the #41 scope decision.
 * Rows carry the artist/album context (#42) and link to the album detail.
 */
function WantedList() {
  const upgrades = usePagedList({
    queryKey: ['music', 'wanted'],
    load: async (query) => {
      const { upgradeCandidates, upgradeCandidatesTotal } = await api.musicWanted(query);
      return { rows: upgradeCandidates, total: upgradeCandidatesTotal };
    },
    pageSize: ROWS_PAGE_SIZE,
  });

  return (
    <>
      <ListSearch label="Search wanted tracks" />
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Upgrade candidates</h2>
          {upgrades.total !== undefined && (
            <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
              {upgrades.total}
            </span>
          )}
        </div>
        <PagedRows
          list={upgrades}
          pagerLabel="Upgrade candidate pages"
          error="Could not load your wanted list."
          loading="Loading…"
          empty="No upgrade candidates — every graded track meets its artist's profile cutoff."
        >
          {(rows) => (
            <ul className="divide-y divide-zinc-800">
              {rows.map((track) => (
                <WantedRow key={track.id} track={track} />
              ))}
            </ul>
          )}
        </PagedRows>
      </section>
    </>
  );
}

/**
 * One wanted-list row (#42): artist — album linking to the album detail,
 * plus the track position/title and the stored format badge — the grade
 * that ranks below the profile cutoff (#41), never a guess.
 */
function WantedRow({ track }: { track: MusicWantedTrackDto }) {
  const badge = musicQualityBadgeText(track.quality);
  return (
    <li className="flex items-baseline gap-3 py-2.5 text-sm">
      <TitleLink
        to={`/music/albums/${track.albumId}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {track.artistName} — {track.albumTitle}
      </TitleLink>
      <span className="shrink-0 text-xs text-zinc-500">{wantedTrackLabel(track)}</span>
      {badge !== null && (
        <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
          {badge}
        </span>
      )}
    </li>
  );
}