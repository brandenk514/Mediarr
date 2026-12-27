import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ErrorMessage } from '../components/Message';
import { OnDiskDot } from '../components/StatusDot';
import { api } from '../lib/api';
import {
  CALENDAR_WINDOW_DAYS,
  calendarWindow,
  episodeTitleClass,
  formatSeasonEpisode,
  groupEpisodesByDate,
  qualityBadgeText,
} from './tv-helpers';

/**
 * What airs when (#104), as it was before the redesign: the calendar for all
 * media types (#597) replaces it.
 */
export function TvCalendar() {
  const [daysFromToday, setDaysFromToday] = useState(0);
  const range = calendarWindow(daysFromToday);

  const calendar = useQuery({
    queryKey: ['tv', 'calendar', range.start, range.end],
    queryFn: () => api.tvCalendar(range.start, range.end),
  });

  const groups = groupEpisodesByDate(calendar.data?.episodes ?? []);

  return (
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
  );
}
