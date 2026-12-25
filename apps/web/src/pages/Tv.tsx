import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TvSeriesListItemDto } from '@mediarr/shared';
import { api } from '../lib/api';
import {
  CALENDAR_WINDOW_DAYS,
  calendarWindow,
  episodeTitleClass,
  formatSeasonEpisode,
  groupEpisodesByDate,
  needsIdentifyLabel,
  qualityBadgeText,
  seriesFileCountLabel,
  seriesInitial,
} from './tv-helpers';
import { ErrorMessage } from '../components/Message';
import { ListLink } from '../components/ListLink';
import { ListSearch } from '../components/ListSearch';
import { PagedRows } from '../components/PagedRows';
import { MonitoredDot, OnDiskDot } from '../components/StatusDot';
import { useViewParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';
import { GRID_PAGE_SIZE, ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';

/**
 * Series-first TV page (issue #124): the tracked library renders as a Seerr-
 * style grid; the calendar + missing views from #104 stay reachable behind
 * the toggle. Cards link to the /tv/series/:id route shell — the detail page
 * itself lands with sub-issue c (#125).
 */

export default function Tv() {
  usePageTitle('TV');
  const [view, setView] = useViewParam(['series', 'calendar']);

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">TV</h1>
          <p className="text-sm text-zinc-400">
            {view === 'series'
              ? 'Your tracked series library'
              : 'Upcoming air dates and missing episodes'}
          </p>
        </div>
        <div
          className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1"
          role="group"
          aria-label="TV view"
        >
          <button
            onClick={() => setView('series')}
            aria-pressed={view === 'series'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'series'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Series
          </button>
          <button
            onClick={() => setView('calendar')}
            aria-pressed={view === 'calendar'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'calendar'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Calendar
          </button>
        </div>
      </header>

      {view === 'series' ? <SeriesLibrary /> : <CalendarAndMissing />}
    </div>
  );
}

/** The series grid (#124): one card per tracked series. */
function SeriesLibrary() {
  const library = usePagedList({
    queryKey: ['tv', 'series'],
    load: async (query) => {
      const { series, total } = await api.tvSeries(query);
      return { rows: series, total };
    },
    pageSize: GRID_PAGE_SIZE,
  });

  return (
    <section className="space-y-4">
      <ListSearch label="Search series" />
      <PagedRows
        list={library}
        name="Series"
        error="Could not load your series."
        loading="Loading series…"
        empty="No series tracked yet."
      >
        {(rows) => (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {rows.map((item) => (
              <SeriesCard key={item.id} item={item} />
            ))}
          </div>
        )}
      </PagedRows>
    </section>
  );
}

/**
 * One library card: poster (with an initial fallback tile), title, and the
 * meta line — file count, the server-ranked quality badge (#124), the
 * needs-identify pill and the monitored dot. Unmonitored series dim.
 */
function SeriesCard({ item }: { item: TvSeriesListItemDto }) {
  const badge = qualityBadgeText(item.bestQuality);
  const identify = needsIdentifyLabel(item.tmdbId);
  return (
    <ListLink
      to={`/tv/series/${item.id}`}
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
            {seriesInitial(item.title)}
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
          <span
            className="font-mono"
            title={`${item.stats.withFile} of ${item.stats.total} episodes have files`}
          >
            {seriesFileCountLabel(item.stats)}
          </span>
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

/** The #104 calendar + missing views, unchanged apart from the toggle. */
function CalendarAndMissing() {
  const [daysFromToday, setDaysFromToday] = useState(0);
  const range = calendarWindow(daysFromToday);

  const calendar = useQuery({
    queryKey: ['tv', 'calendar', range.start, range.end],
    queryFn: () => api.tvCalendar(range.start, range.end),
  });
  const missing = usePagedList({
    queryKey: ['tv', 'missing'],
    load: async (query) => {
      const { episodes, total } = await api.tvMissing(query);
      return { rows: episodes, total };
    },
    pageSize: ROWS_PAGE_SIZE,
  });

  const groups = groupEpisodesByDate(calendar.data?.episodes ?? []);

  return (
    <>
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Calendar</h2>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setDaysFromToday((days) => days - CALENDAR_WINDOW_DAYS)}
              className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800"
              aria-label="Previous window"
            >
              ‹ Prev
            </button>
            <button
              onClick={() => setDaysFromToday(0)}
              className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
              disabled={daysFromToday === 0}
            >
              Today
            </button>
            <span className="px-1 text-sm text-zinc-400">
              {range.start} → {range.end}
            </span>
            <button
              onClick={() => setDaysFromToday((days) => days + CALENDAR_WINDOW_DAYS)}
              className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800"
              aria-label="Next window"
            >
              Next ›
            </button>
          </div>
        </div>

        {calendar.isError && (
          <ErrorMessage>Could not load the calendar.</ErrorMessage>
        )}
        {calendar.isLoading && <p className="text-sm text-zinc-500">Loading calendar…</p>}
        {calendar.data && groups.length === 0 && (
          <p className="text-sm text-zinc-500">Nothing airing in this window.</p>
        )}
        {groups.length > 0 && (
          <div className="divide-y divide-zinc-800">
            {groups.map((group) => (
              <div key={group.date} className="py-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                  {group.date}
                </p>
                <ul className="space-y-1.5">
                  {group.episodes.map((episode) => {
                    // Graded quality badge (issue #112); ungraded rows show none.
                    const badge = qualityBadgeText(episode.quality);
                    return (
                      <li
                        key={episode.episodeId}
                        className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm sm:flex-nowrap"
                      >
                        <span className="w-16 shrink-0 font-mono text-zinc-400">
                          {formatSeasonEpisode(episode.seasonNumber, episode.episodeNumber)}
                        </span>
                        <span className={episodeTitleClass}>
                          {episode.title ?? 'Unknown title'}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-zinc-500 sm:flex-initial">
                    {episode.seriesTitle}
                  </span>
                        {badge !== null && (
                          <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                            {badge}
                          </span>
                        )}
                        <OnDiskDot hasFile={episode.hasFile} />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Missing episodes</h2>
          {missing.total !== undefined && (
            <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
              {missing.total}
            </span>
          )}
        </div>
        <div className="space-y-4">
          <ListSearch label="Search missing episodes" />
          <PagedRows
            list={missing}
            name="Missing episode"
            error="Could not load missing episodes."
            loading="Loading…"
            empty="Nothing missing — every aired episode has a file."
          >
            {(rows) => (
              <ul className="divide-y divide-zinc-800">
                {rows.map((episode) => {
                  const badge = qualityBadgeText(episode.quality);
                  return (
                    <li
                      key={episode.episodeId}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 text-sm sm:flex-nowrap"
                    >
                      <span className="w-24 shrink-0 text-zinc-500">
                        {episode.airDate.slice(0, 10)}
                      </span>
                      <span className="w-16 shrink-0 font-mono text-zinc-400">
                        {formatSeasonEpisode(episode.seasonNumber, episode.episodeNumber)}
                      </span>
                      <span className={episodeTitleClass}>
                        {episode.title ?? 'Unknown title'}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-zinc-500 sm:flex-initial">
                        {episode.seriesTitle}
                      </span>
                      {badge !== null && (
                        <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                          {badge}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </PagedRows>
        </div>
      </section>
    </>
  );
}