import { useEffect, useRef, useState, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '../components/Button';
import { BackIcon, ForwardIcon } from '../components/icons';
import { LibraryHeader } from '../components/LibraryHeader';
import { ListSearch } from '../components/ListSearch';
import { MissingEpisodes } from '../components/MissingEpisodes';
import { ReleaseGrid, type Picked } from '../components/ReleaseGrid';
import { ReleaseRows } from '../components/ReleaseRows';
import { ErrorState } from '../components/states';
import { ViewPills } from '../components/ViewPills';
import { api } from '../lib/api';
import {
  addDays,
  CALENDAR_TYPES,
  firstDayToShow,
  localDay,
  releasesByDay,
  separateEpisodes,
  useCalendarChoice,
  weekStart,
  WINDOW_DAYS,
  type Release,
} from '../lib/calendar';
import { dayText } from '../lib/dates';
import { moduleLabel } from '../lib/module-label';
import { usePageTitle } from '../lib/page-title';
import { useFollowGets } from '../lib/wanted-gets';

function useDayName(today: string) {
  const { t, i18n } = useTranslation();
  return (day: string) => {
    const date = dayText(day, i18n.language, { weekday: 'long' });
    return day === today ? t('calendar.todayIs', { date }) : date;
  };
}

/** The day that was picked in the grid, with everything that comes out on it. */
function PickedDay({
  day,
  today,
  releases,
  picked,
  headingRef,
}: {
  day: string;
  today: string;
  releases: Release[];
  /** Null until the user picks something. */
  picked: Picked | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { t } = useTranslation();
  const dayName = useDayName(today);
  return (
    <section className="scroll-my-4 rounded-lg bg-surface px-5 pt-4 pb-3">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="mb-3 text-[22px] leading-tight font-bold tracking-[-0.015em] outline-none"
      >
        {dayName(day)}{' '}
        <span className="ml-1.5 text-base font-normal tracking-normal text-ink-soft">
          {t('calendar.releases', { count: separateEpisodes(releases).length })}
        </span>
      </h2>
      <ReleaseRows releases={releases} highlighted={picked?.key} />
    </section>
  );
}

/** Every day with a release, under its date. */
function DayList({ days, today }: { days: Map<string, Release[]>; today: string }) {
  const dayName = useDayName(today);
  return (
    <div className="space-y-7">
      {[...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, releases]) => (
        <section key={day} className="gap-x-8 lg:flex">
          <h3
            className={`mb-2.5 shrink-0 text-lg leading-snug font-bold lg:w-50 lg:pt-3 ${
              day < today ? 'text-ink-muted' : ''
            }`}
          >
            {dayName(day)}
          </h3>
          <div className="min-w-0 flex-1">
            <ReleaseRows releases={releases} />
          </div>
        </section>
      ))}
    </div>
  );
}

/** What comes out when, for every media type (#597), and the episodes that are missing. */
export default function Calendar() {
  const { t, i18n } = useTranslation();
  usePageTitle(t('calendar.title'));
  const today = localDay(new Date());
  const thisWeek = weekStart(today);
  const choice = useCalendarChoice(thisWeek);
  const { start, view } = choice;
  const end = addDays(start, WINDOW_DAYS - 1);
  const [lastPicked, setPicked] = useState<Picked | null>(null);
  const dayHeadingRef = useRef<HTMLHeadingElement>(null);

  // The day opens below the grid, maybe out of sight and many Tab stops away.
  // Only for a pick: a picked day that shows again, such as after a look at
  // other weeks, must leave the focus where it is.
  useEffect(() => {
    if (lastPicked === null) return;
    const heading = dayHeadingRef.current;
    heading?.focus({ preventScroll: true });
    heading?.closest('section')?.scrollIntoView?.({ block: 'nearest' });
  }, [lastPicked]);

  const visibility = useQuery({ queryKey: ['module-visibility'], queryFn: api.moduleVisibility });
  const hidden = visibility.data?.hidden ?? [];
  const types = CALENDAR_TYPES.filter(({ module }) => !hidden.includes(module));
  const type = types.find((one) => one.type === choice.type);

  const query = useQuery({
    queryKey: ['calendar', start],
    queryFn: () => api.calendar(start, end),
  });
  useFollowGets('tv');
  useFollowGets('movies');
  useFollowGets('music');
  useFollowGets('books');

  const items = query.data?.items ?? [];
  const days = releasesByDay(type ? items.filter((item) => item.mediaType === type.type) : items);
  // What was picked can be gone: other weeks, or another media type.
  const picked = lastPicked !== null && days.has(lastPicked.day) ? lastPicked : null;
  const shownDay = picked?.day ?? firstDayToShow([...days.keys()], today);

  const isNow = start === thisWeek;
  const range = t('calendar.range', {
    from: dayText(start, i18n.language),
    // The year only where it isn't plain which one is meant.
    to: dayText(end, i18n.language, isNow ? {} : { year: 'numeric' }),
  });

  function statusText(): string | null {
    if (query.isPending) return t('calendar.loading');
    if (!query.data || days.size > 0) return null;
    return type
      ? t('calendar.emptyType', { type: moduleLabel(t, type.module) })
      : t('calendar.empty');
  }

  return (
    <div className="space-y-6 pt-6">
      <LibraryHeader
        title={t('calendar.title')}
        look="separate"
        label={t('calendar.type')}
        views={[
          { id: 'all', label: t('calendar.everything') },
          ...types.map((one) => ({ id: one.type, label: moduleLabel(t, one.module) })),
        ]}
        value={type?.type ?? 'all'}
        onChange={choice.setType}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="flex flex-wrap items-center gap-1 max-sm:contents">
          <div className="flex items-center gap-1">
            <IconButton
              label={t('calendar.earlier')}
              className="-ml-3"
              onClick={() => choice.setStart(addDays(start, -WINDOW_DAYS))}
            >
              <BackIcon />
            </IconButton>
            <h2
              aria-live="polite"
              className="text-lg leading-tight font-bold tracking-[-0.015em] sm:text-[22px]"
            >
              {range}
            </h2>
            <IconButton
              label={t('calendar.later')}
              onClick={() => choice.setStart(addDays(start, WINDOW_DAYS))}
            >
              <ForwardIcon />
            </IconButton>
          </div>
          {/* aria-disabled, not gone: the keyboard focus must stay on it. */}
          <Button
            aria-disabled={isNow}
            onClick={isNow ? undefined : () => choice.setStart(thisWeek)}
          >
            {t('calendar.today')}
          </Button>
        </div>
        {/* Up here, where it is in sight and moves nothing when it changes. */}
        <p role="status" className="min-w-0 flex-1 text-base text-ink-soft">
          {statusText()}
        </p>
        <ViewPills
          label={t('calendar.view')}
          views={[
            { id: 'month', label: t('calendar.month') },
            { id: 'list', label: t('calendar.list') },
          ]}
          value={view}
          onChange={choice.setView}
        />
      </div>

      {query.isError && !query.data ? (
        <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
          {t('calendar.error')}
        </ErrorState>
      ) : (
        <>
          {view === 'month' && (
            <div>
              <ReleaseGrid
                start={start}
                today={today}
                days={days}
                picked={picked}
                onPick={setPicked}
              />
            </div>
          )}
          {view === 'list' && <DayList days={days} today={today} />}
          {view === 'month' && shownDay !== undefined && (
            <PickedDay
              day={shownDay}
              today={today}
              releases={days.get(shownDay) ?? []}
              picked={picked}
              headingRef={dayHeadingRef}
            />
          )}
        </>
      )}

      {types.some((one) => one.type === 'tv') && (
        <div className="pt-6">
          <MissingEpisodes
            title={(total) =>
              total === undefined
                ? t('calendar.missing')
                : t('calendar.missingCount', { count: total })
            }
            search={<ListSearch label={t('calendar.searchMissing')} />}
          />
        </div>
      )}
    </div>
  );
}
