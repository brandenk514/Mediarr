import type { MovieDto, MovieLibraryItemDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { needsIdentifyLabel, posterInitial, qualityBadgeText } from '../lib/media-helpers';
import { ListLink } from '../components/ListLink';
import { ListSearch } from '../components/ListSearch';
import { PagedRows } from '../components/PagedRows';
import { MonitoredDot } from '../components/StatusDot';
import { useViewParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';
import { GRID_PAGE_SIZE, ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';

/**
 * Movie page (issue #38): the tracked library renders as the same Seerr-style
 * grid the TV page uses (#124), and the wanted view (#37) — missing files
 * plus upgrade candidates — stays reachable behind the toggle. Cards link to
 * the /movies/:id detail route, which carries the management flows.
 */

export default function Movies() {
  usePageTitle('Movies');
  const [view, setView] = useViewParam(['library', 'wanted']);

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Movies</h1>
          <p className="text-sm text-zinc-400">
            {view === 'library'
              ? 'Your tracked movie library'
              : 'Missing files and upgrade candidates'}
          </p>
        </div>
        <div
          className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1"
          role="group"
          aria-label="Movies view"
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

      {view === 'library' ? <MovieLibrary /> : <WantedList />}
    </div>
  );
}

/** The movie grid (#38): one card per tracked movie. */
function MovieLibrary() {
  const library = usePagedList({
    queryKey: ['movies', 'library'],
    load: async (query) => {
      const { movies, total } = await api.movieLibrary(query);
      return { rows: movies, total };
    },
    pageSize: GRID_PAGE_SIZE,
  });

  return (
    <section className="space-y-4">
      <ListSearch label="Search movies" />
      <PagedRows
        list={library}
        name="Movies"
        error="Could not load your movies."
        loading="Loading movies…"
        empty="No movies tracked yet."
      >
        {(rows) => (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {rows.map((item) => (
              <MovieCard key={item.id} item={item} />
            ))}
          </div>
        )}
      </PagedRows>
    </section>
  );
}

/**
 * One library card: poster (with an initial fallback tile), title, and the
 * meta line — the year, the stored quality badge (#37), the needs-identify
 * pill and the monitored dot. Unmonitored movies dim. Movies are flat, so
 * the card carries the whole movie: the badge only exists once a file is
 * graded, which doubles as the file-state signal.
 */
function MovieCard({ item }: { item: MovieLibraryItemDto }) {
  const badge = qualityBadgeText(item.quality);
  const identify = needsIdentifyLabel(item.tmdbId);
  return (
    <ListLink
      to={`/movies/${item.id}`}
      className="group rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-500"
    >
      <div
        className={`aspect-[2/3] overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 ${
          item.monitored ? '' : 'opacity-60'
        }`}
      >
        {item.posterUrl === null ? (
          <div
            className="flex h-full w-full items-center justify-center bg-zinc-800/60 text-4xl font-bold text-zinc-600"
            aria-hidden="true"
          >
            {posterInitial(item.title)}
          </div>
        ) : (
          <img
            src={item.posterUrl}
            alt={item.title}
            loading="lazy"
            className="h-full w-full object-cover transition group-hover:opacity-90"
          />
        )}
      </div>
      <div className="mt-2 space-y-1.5">
        <p className="truncate text-sm font-medium text-zinc-200" title={item.title}>
          {item.title}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
          {item.year !== null && <span className="font-mono">{item.year}</span>}
          {badge !== null && (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-zinc-400">
              {badge}
            </span>
          )}
          {identify !== null && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-400">
              {identify}
            </span>
          )}
          <MonitoredDot monitored={item.monitored} />
        </div>
      </div>
    </ListLink>
  );
}

/** The wanted view (#37/#38): missing movies plus upgrade candidates. */
function WantedList() {
  const missing = usePagedList({
    queryKey: ['movies', 'wanted', 'missing'],
    load: async (query) => {
      const { movies, total } = await api.movieMissing(query);
      return { rows: movies, total };
    },
    pageSize: ROWS_PAGE_SIZE,
  });
  const upgrades = usePagedList({
    queryKey: ['movies', 'wanted', 'upgrades'],
    load: async (query) => {
      const { upgradeCandidates, upgradeCandidatesTotal } = await api.movieWanted(query);
      return { rows: upgradeCandidates, total: upgradeCandidatesTotal };
    },
    pageSize: ROWS_PAGE_SIZE,
    pageParam: 'upgradePage',
  });

  return (
    <>
      <ListSearch label="Search wanted movies" />
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Missing</h2>
          {missing.total !== undefined && (
            <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
              {missing.total}
            </span>
          )}
        </div>
        <PagedRows
          list={missing}
          name="Missing"
          error="Could not load missing movies."
          loading="Loading…"
          empty="Nothing missing — every monitored movie has a file."
        >
          {(rows) => (
            <ul className="divide-y divide-zinc-800">
              {rows.map((movie) => (
                <WantedRow key={movie.id} movie={movie} />
              ))}
            </ul>
          )}
        </PagedRows>
      </section>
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
          name="Upgrade candidate"
          error="Could not load upgrade candidates."
          loading="Loading…"
          empty="No upgrade candidates — every graded file meets its profile's cutoff."
        >
          {(rows) => (
            <ul className="divide-y divide-zinc-800">
              {rows.map((movie) => (
                <WantedRow key={movie.id} movie={movie} showQuality />
              ))}
            </ul>
          )}
        </PagedRows>
      </section>
    </>
  );
}

/**
 * One wanted-list row (issue #38): title + year linking to the detail page,
 * plus the stored quality badge for upgrade candidates — the grade that
 * ranks below the profile cutoff (#37), never a guess.
 */
function WantedRow({ movie, showQuality = false }: { movie: MovieDto; showQuality?: boolean }) {
  const badge = showQuality ? qualityBadgeText(movie.quality) : null;
  return (
    <li className="flex items-baseline gap-3 py-2.5 text-sm">
      <ListLink
        to={`/movies/${movie.id}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {movie.title}
        {movie.year !== null ? ` (${movie.year})` : ''}
      </ListLink>
      {badge !== null && (
        <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
          {badge}
        </span>
      )}
    </li>
  );
}