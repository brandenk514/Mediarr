import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { addDays, WINDOW_DAYS, type Release } from '../lib/calendar';
import { dayText, weekdayText } from '../lib/dates';
import { kindText } from '../lib/titles';
import { ReleaseArtwork, releaseNote } from './ReleaseRows';

/** A day has room for this many rows. */
const ROWS = 3;

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

export interface Picked {
  day: string;
  /** Of the release; undefined when the whole day was picked. */
  key?: string;
}

/** The text of a release: its title, what comes out, and that it is missing. */
function ReleaseText({ release, day }: { release: Release; day: string }) {
  const { t, i18n } = useTranslation();
  const note = releaseNote(t, i18n.language, release);
  const missing = release.items.filter(({ status }) => status === 'missing').length;
  const isMissing = release.status === 'missing';
  return (
    <>
      <span className="sr-only">{day}:</span>{' '}
      <span className="block truncate font-semibold text-ink">{release.title}</span>
      <span className="sr-only">, {kindText(t, release.kind, null)},</span>{' '}
      <span className={`block truncate ${isMissing ? 'text-problem' : 'text-ink-soft'}`}>
        {!isMissing
          ? note
          : missing < release.items.length
            ? t('calendar.someMissing', { note, missing })
            : t('calendar.allMissing', { note })}
      </span>
    </>
  );
}

const BUTTON_CLASS = 'w-full cursor-pointer rounded-sm text-left leading-snug';
const PICKED_CLASS = 'ring-3 ring-accent';

/** What comes out on one day, in a box that is the same height for every day. */
function Day({
  day,
  label,
  releases,
  picked,
  onPick,
}: {
  day: string;
  /** With the weekday, for screen readers. */
  label: string;
  releases: Release[];
  picked: Picked | null;
  onPick: (picked: Picked) => void;
}) {
  const { t } = useTranslation();
  const isPicked = (key?: string) => picked?.day === day && picked.key === key;
  const [only] = releases;
  if (only === undefined) return null;

  if (releases.length === 1) {
    return (
      <button
        type="button"
        aria-pressed={isPicked(only.key)}
        onClick={() => onPick({ day, key: only.key })}
        className={`${BUTTON_CLASS} flex min-h-0 flex-1 flex-col gap-1.5 text-sm`}
      >
        <span
          className={`relative block min-h-0 w-full flex-1 rounded-sm ${isPicked(only.key) ? PICKED_CLASS : ''}`}
        >
          <ReleaseArtwork release={only} />
        </span>
        <span className="block w-full">
          <ReleaseText release={only} day={label} />
        </span>
      </button>
    );
  }

  const shown = releases.length > ROWS ? releases.slice(0, ROWS - 1) : releases;
  return (
    <>
      {shown.map((release) => (
        <button
          key={release.key}
          type="button"
          aria-pressed={isPicked(release.key)}
          onClick={() => onPick({ day, key: release.key })}
          className={`${BUTTON_CLASS} flex h-11 shrink-0 items-center gap-2 bg-field text-[13px] hover:bg-control ${
            isPicked(release.key) ? PICKED_CLASS : ''
          }`}
        >
          <span className="relative block size-11 shrink-0">
            <ReleaseArtwork release={release} />
          </span>
          <span className="block min-w-0 flex-1 pr-1.5">
            <ReleaseText release={release} day={label} />
          </span>
        </button>
      ))}
      {shown.length < releases.length && (
        <button
          type="button"
          aria-pressed={isPicked()}
          onClick={() => onPick({ day })}
          className={`${BUTTON_CLASS} h-11 shrink-0 bg-field px-2.5 text-sm font-semibold hover:bg-control ${
            isPicked() ? PICKED_CLASS : ''
          }`}
        >
          <span className="sr-only">{label}:</span>{' '}
          {t('calendar.more', { count: releases.length - shown.length })}
        </button>
      )}
    </>
  );
}

/** Four weeks as a grid. It scrolls sideways where the days don't fit. */
export function ReleaseGrid({
  start,
  today,
  days,
  picked,
  onPick,
}: {
  /** The Sunday it starts with. */
  start: string;
  today: string;
  days: Map<string, Release[]>;
  picked: Picked | null;
  onPick: (picked: Picked) => void;
}) {
  const { t, i18n } = useTranslation();

  function numberOf(day: string, index: number): ReactNode {
    if (day === today) return t('calendar.today');
    // The month where it starts, and on the first day shown.
    return index === 0 || day.endsWith('-01')
      ? dayText(day, i18n.language, { month: 'short' })
      : Number(day.slice(-2));
  }

  return (
    <div className="-m-1 overflow-x-auto p-1">
      <div className="min-w-245 space-y-1.5">
        {/* Every day says its own weekday to screen readers. */}
        <div
          aria-hidden="true"
          className="grid grid-cols-7 gap-1.5 text-sm font-semibold text-ink-muted"
        >
          {WEEKDAYS.map((weekday) => (
            <span key={weekday}>{weekdayText(weekday, i18n.language, 'short')}</span>
          ))}
        </div>
        <ol className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: WINDOW_DAYS }, (_, index) => {
            const day = addDays(start, index);
            const releases = days.get(day) ?? [];
            const label = dayText(day, i18n.language, { weekday: 'long' });
            const isToday = day === today;
            return (
              <li
                key={day}
                aria-current={isToday ? 'date' : undefined}
                className={`flex h-51 min-w-0 flex-col gap-1.5 rounded-md p-2 ${
                  isToday ? 'bg-raised' : releases.length > 0 ? 'bg-surface' : 'bg-surface/50'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`shrink-0 self-start rounded-full px-2 text-sm leading-7 font-bold ${
                    isToday ? 'bg-accent text-on-accent' : day < today ? 'text-ink-muted' : ''
                  }`}
                >
                  {numberOf(day, index)}
                </span>
                {releases.length === 0 && <span className="sr-only">{label}</span>}
                <Day day={day} label={label} releases={releases} picked={picked} onPick={onPick} />
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
