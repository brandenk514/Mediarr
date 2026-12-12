import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import {
  CALENDAR_WINDOW_DAYS,
  calendarWindow,
  formatSeasonEpisode,
  groupEpisodesByDate,
  qualityBadgeText,
} from './tv-helpers';

/**
 * Minimal TV calendar + missing-episodes page (issue #104). Slice F (#28)
 * grows this into the full Seerr-style UI (series list/detail, calendar
 * grid); this page proves the data end-to-end.
 */
export default function Tv() {
  const [daysFromToday, setDaysFromToday] = useState(0);
  const range = calendarWindow(daysFromToday);

  const calendar = useQuery({
    queryKey: ['tv', 'calendar', range.start, range.end],
    queryFn: () => api.tvCalendar(range.start, range.end),
  });
  const missing = useQuery({ queryKey: ['tv', 'missing'], queryFn: api.tvMissing });

  const groups = groupEpisodesByDate(calendar.data?.episodes ?? []);

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">TV</h1>
        <p className="text-sm text-zinc-400">Upcoming air dates and missing episodes</p>
      </header>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Calendar</h2>
          <div className="flex items-center gap-2">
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
          <p className="text-sm text-red-400">Could not load the calendar.</p>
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
                        className="flex items-baseline gap-3 text-sm"
                      >
                        <span className="w-16 shrink-0 font-mono text-zinc-400">
                          {formatSeasonEpisode(episode.seasonNumber, episode.episodeNumber)}
                        </span>
                        <span className="flex-1 truncate text-zinc-200">
                          {episode.title ?? 'Unknown title'}
                        </span>
                        <span className="truncate text-zinc-500">{episode.seriesTitle}</span>
                        {badge !== null && (
                          <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                            {badge}
                          </span>
                        )}
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${
                            episode.hasFile ? 'bg-emerald-500' : 'bg-zinc-600'
                          }`}
                          title={episode.hasFile ? 'On disk' : 'No file'}
                        />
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
          {missing.data && (
            <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
              {missing.data.episodes.length}
            </span>
          )}
        </div>
        {missing.isError && <p className="text-sm text-red-400">Could not load missing episodes.</p>}
        {missing.isLoading && <p className="text-sm text-zinc-500">Loading…</p>}
        {missing.data && missing.data.episodes.length === 0 && (
          <p className="text-sm text-zinc-500">
            Nothing missing — every aired episode has a file.
          </p>
        )}
        {missing.data && missing.data.episodes.length > 0 && (
          <ul className="divide-y divide-zinc-800">
            {missing.data.episodes.map((episode) => {
              const badge = qualityBadgeText(episode.quality);
              return (
                <li
                  key={episode.episodeId}
                  className="flex items-baseline gap-3 py-2.5 text-sm"
                >
                  <span className="w-24 shrink-0 text-zinc-500">
                    {episode.airDate.slice(0, 10)}
                  </span>
                  <span className="w-16 shrink-0 font-mono text-zinc-400">
                    {formatSeasonEpisode(episode.seasonNumber, episode.episodeNumber)}
                  </span>
                  <span className="flex-1 truncate text-zinc-200">
                    {episode.title ?? 'Unknown title'}
                  </span>
                  <span className="truncate text-zinc-500">{episode.seriesTitle}</span>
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
      </section>
    </div>
  );
}