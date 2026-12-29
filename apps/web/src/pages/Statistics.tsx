import type { TFunction } from 'i18next';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type {
  StatsCountUnit,
  StatsDecadeCountDto,
  StatsHistoryDayDto,
  StatsModuleStatsDto,
  StatsMonthCountDto,
  StatsQualityCountDto,
} from '@mediarr/shared';
import { LibraryHeader } from '../components/LibraryHeader';
import {
  CompletionCard,
  ColumnChart,
  GrowthChart,
  PipelineList,
  QualityChart,
  StatsPanel,
  type GrowthPoint,
} from '../components/stats-charts';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { api } from '../lib/api';
import { dateText, monthText } from '../lib/dates';
import { ALL_MEDIA, useMediaParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';

/** The grabbed-per-day chart's window (#264): the last 14 UTC days. */
const GRABBED_DAYS = 14;

/** The charts' shared figures: what both endpoints answer with (#260). */
interface ChartSet {
  have: number;
  missing: number;
  percent: number | null;
  addedPerMonth: StatsMonthCountDto[];
  decades: StatsDecadeCountDto[];
  quality: StatsQualityCountDto[];
}

/**
 * #510's percent, rounded down; null when there is nothing to count. The
 * server sends it per module — the page recomputes it for a summed set,
 * because averaging percents would misreport the library.
 */
function percentOf(have: number, missing: number): number | null {
  if (have + missing === 0) {
    return null;
  }
  // Multiply before dividing: 29 / 50 * 100 floors to 57, while 29 * 100 / 50
  // is exactly 58 — the division first loses the integer (#628 review).
  return Math.floor((have * 100) / (have + missing));
}

function moduleLabel(t: TFunction, moduleId: string): string {
  switch (moduleId) {
    case 'tv':
      return t('tv.title');
    case 'movies':
      return t('movies.title');
    case 'music':
      return t('music.title');
    case 'books':
      return t('books.title');
    default:
      return moduleId;
  }
}

/** The kinds a chart's caption counts, for one view or all of them. */
function scopeLabel(t: TFunction, moduleId: string): string {
  switch (moduleId) {
    case 'tv':
      return t('stats.scope.tv');
    case 'movies':
      return t('stats.scope.movies');
    case 'music':
      return t('stats.scope.music');
    case 'books':
      return t('stats.scope.books');
    default:
      return t('stats.scope.all');
  }
}

/** The module's file-state unit in words, pluralized by the count (#510). */
function unitWord(t: TFunction, unit: StatsCountUnit, count: number): string {
  switch (unit) {
    case 'episodes':
      return t('stats.unitEpisodes', { count });
    case 'movies':
      return t('stats.unitMovies', { count });
    case 'albums':
      return t('stats.unitAlbums', { count });
    case 'books':
      return t('stats.unitBooks', { count });
  }
}

/** One module's set as the charts draw it. */
function chartSetOf(mod: StatsModuleStatsDto): ChartSet {
  return {
    have: mod.have,
    missing: mod.missing,
    percent: mod.percent,
    addedPerMonth: mod.addedPerMonth,
    decades: mod.decades,
    quality: mod.quality,
  };
}

/**
 * The visible modules' sets summed into one (#264's "All" view): counts
 * add, months and decades merge by their key, qualities merge by label and
 * the percent recomputes from the summed counts.
 */
function sumChartSets(modules: StatsModuleStatsDto[]): ChartSet {
  const have = modules.reduce((total, mod) => total + mod.have, 0);
  const missing = modules.reduce((total, mod) => total + mod.missing, 0);
  const months = new Map<string, number>();
  const decades = new Map<number, number>();
  const quality = new Map<string, number>();
  for (const mod of modules) {
    for (const row of mod.addedPerMonth) {
      months.set(row.month, (months.get(row.month) ?? 0) + row.count);
    }
    for (const row of mod.decades) {
      decades.set(row.decade, (decades.get(row.decade) ?? 0) + row.count);
    }
    for (const row of mod.quality) {
      quality.set(row.label, (quality.get(row.label) ?? 0) + row.count);
    }
  }
  return {
    have,
    missing,
    percent: percentOf(have, missing),
    addedPerMonth: [...months.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([month, count]) => ({ month, count })),
    decades: [...decades.entries()]
      .sort(([left], [right]) => left - right)
      .map(([decade, count]) => ({ decade, count })),
    quality: [...quality.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label)),
  };
}

/** The growth chart's points: titles per recorded day, oldest first. */
function growthPoints(
  rows: StatsHistoryDayDto[],
  moduleId: string | null,
  language: string,
): GrowthPoint[] {
  const perDay = new Map<string, number>();
  for (const row of rows) {
    if (moduleId !== null && row.moduleId !== moduleId) {
      continue;
    }
    perDay.set(row.day, (perDay.get(row.day) ?? 0) + row.titles);
  }
  return [...perDay.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([day, titles]) => ({ day, label: dateText(day, language), titles }));
}

/** The UTC day keys of the grabbed chart's window, oldest first. */
function windowDays(now: Date, days: number): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: days }, (_, index) =>
    new Date(today - (days - 1 - index) * 86_400_000).toISOString().slice(0, 10),
  );
}

/** One grabbed day's bytes and unknown-size grabs inside the window. */
function grabbedDays(
  rows: StatsHistoryDayDto[],
  moduleId: string | null,
  days: readonly string[],
): { day: string; bytes: number; unknown: number }[] {
  const inWindow = new Set(days);
  const perDay = new Map<string, { bytes: number; unknown: number }>();
  for (const row of rows) {
    if (moduleId !== null && row.moduleId !== moduleId) {
      continue;
    }
    if (!inWindow.has(row.day)) {
      continue;
    }
    const entry = perDay.get(row.day) ?? { bytes: 0, unknown: 0 };
    entry.bytes += row.grabbedBytes;
    entry.unknown += row.grabbedUnknownSize;
    perDay.set(row.day, entry);
  }
  return days.map((day) => ({ day, ...(perDay.get(day) ?? { bytes: 0, unknown: 0 }) }));
}

/** A module's completion card: the percent, the bar and the way to missing. */
function completionCard(t: TFunction, mod: StatsModuleStatsDto) {
  const total = mod.have + mod.missing;
  const footer =
    mod.missing > 0 ? (
      <Link
        to={`/${mod.moduleId}?view=wanted`}
        className="font-semibold text-accent-ink underline underline-offset-2"
      >
        {t('stats.seeMissing', { count: mod.missing })}
      </Link>
    ) : total > 0 ? (
      <span className="text-ink-soft">{t('stats.nothingMissing')}</span>
    ) : null;
  return (
    <CompletionCard
      key={mod.moduleId}
      name={moduleLabel(t, mod.moduleId)}
      percent={mod.percent}
      sentence={
        total > 0
          ? t('stats.youHave', {
              have: mod.have,
              total,
              unit: unitWord(t, mod.unit, total),
            })
          : t('stats.noToCount')
      }
      footer={footer}
    />
  );
}

/** The Statistics page: how complete the library is and how it grew (#264). */
export default function Statistics() {
  const { t, i18n } = useTranslation();
  usePageTitle(t('stats.title'));
  const overview = useQuery({ queryKey: ['stats', 'overview'], queryFn: api.statsOverview });
  const modules = overview.data?.modules ?? [];
  // The media switch lives in the URL (#395's posture): a reload, a bookmark
  // or the Back button brings the same view back. A module hidden since the
  // link (#166) drops out of the overview, so its value falls back to all.
  const [chosen, setMedia] = useMediaParam();
  const active = modules.some((mod) => mod.moduleId === chosen) ? chosen : ALL_MEDIA;
  const moduleQuery = useQuery({
    queryKey: ['stats', 'module', active],
    queryFn: () => api.statsModule(active),
    enabled: active !== 'all',
  });
  // The history scope follows the switch: one module's rows, or the visible
  // modules' rows the page sums. firstDay answers either way (#263).
  const history = useQuery({
    queryKey: ['stats', 'history', active],
    queryFn: () => api.statsHistory(active === 'all' ? {} : { module: active }),
  });

  const views = [
    { id: ALL_MEDIA, label: t('stats.all') },
    ...modules.map((mod) => ({ id: mod.moduleId, label: moduleLabel(t, mod.moduleId) })),
  ];

  const chart =
    active === 'all'
      ? modules.length > 0
        ? sumChartSets(modules)
        : null
      : moduleQuery.data !== undefined
        ? chartSetOf(moduleQuery.data)
        : null;
  const cards =
    active === 'all' ? modules.map((mod) => completionCard(t, mod)) : moduleQuery.data !== undefined ? [completionCard(t, moduleQuery.data)] : [];
  const language = i18n.language;
  const growth = history.data !== undefined ? growthPoints(history.data.rows, active === 'all' ? null : active, language) : [];
  const firstGrowth = growth[0];
  const grabbedWindow = history.data !== undefined ? grabbedDays(history.data.rows, active === 'all' ? null : active, windowDays(new Date(), GRABBED_DAYS)) : [];
  const grabbedUnknown = grabbedWindow.reduce((total, day) => total + day.unknown, 0);
  const pipeline =
    active === 'all' ? overview.data?.totals : moduleQuery.data?.pipeline;

  const growthPanel = (
    <StatsPanel
      title={t('stats.growthTitle')}
      note={
        history.data?.firstDay !== undefined && history.data.firstDay !== null
          ? t('stats.growthNote', {
              scope: scopeLabel(t, active),
              day: dateText(history.data.firstDay, language),
            })
          : undefined
      }
    >
      {history.isPending ? (
        <LoadingState>{t('stats.loading')}</LoadingState>
      ) : history.isError ? (
        <ErrorState onRetry={() => void history.refetch()}>{t('stats.error')}</ErrorState>
      ) : firstGrowth === undefined ? (
        <p className="text-sm text-ink-soft">{t('stats.noHistory')}</p>
      ) : (
        <GrowthChart
          points={growth}
          startLabel={dateText(firstGrowth.day, language)}
          endLabel={t('stats.today')}
        />
      )}
    </StatsPanel>
  );

  const grabbedPanel = (
    <StatsPanel
      title={t('stats.grabbedTitle')}
      note={
        grabbedUnknown > 0
          ? t('stats.grabbedNoteUnknown', { count: grabbedUnknown })
          : t('stats.grabbedNote')
      }
    >
      {history.isPending ? (
        <LoadingState>{t('stats.loading')}</LoadingState>
      ) : history.isError ? (
        <ErrorState onRetry={() => void history.refetch()}>{t('stats.error')}</ErrorState>
      ) : (
        <ColumnChart
          bars={grabbedWindow.map((day) => ({
            label: String(Number(day.day.slice(8))),
            value: day.bytes,
            display: t('stats.sizeGb', { value: (day.bytes / 1e9).toFixed(1) }),
          }))}
        />
      )}
    </StatsPanel>
  );

  const content = (
    <div className="space-y-4 sm:space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{cards}</div>
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
        {growthPanel}
        <StatsPanel title={t('stats.qualityTitle')} note={t('stats.qualityNote', { units: active === 'all' ? t('stats.unitsAll') : unitWord(t, modules.find((mod) => mod.moduleId === active)?.unit ?? 'episodes', 2) })}>
          {chart === null || chart.quality.length === 0 ? (
            <p className="text-sm text-ink-soft">{t('stats.noQuality')}</p>
          ) : (
            <QualityChart rows={chart.quality} />
          )}
        </StatsPanel>
        <StatsPanel title={t('stats.addedTitle')} note={t('stats.addedNote', { scope: scopeLabel(t, active) })}>
          {chart === null ? (
            <LoadingState>{t('stats.loading')}</LoadingState>
          ) : (
            <ColumnChart
              bars={chart.addedPerMonth.map((row) => ({
                label: monthText(row.month, language),
                value: row.count,
                display: String(row.count),
              }))}
            />
          )}
        </StatsPanel>
        <StatsPanel title={t('stats.decadeTitle')} note={t('stats.decadeNote', { scope: scopeLabel(t, active) })}>
          {chart === null ? (
            <LoadingState>{t('stats.loading')}</LoadingState>
          ) : chart.decades.length === 0 ? (
            <p className="text-sm text-ink-soft">{t('stats.noDecades')}</p>
          ) : (
            <ColumnChart
              bars={chart.decades.map((row) => ({
                label: t('stats.decadeLabel', { decade: row.decade }),
                value: row.count,
                display: String(row.count),
              }))}
            />
          )}
        </StatsPanel>
        {grabbedPanel}
        <StatsPanel title={t('stats.grabsTitle')} note={t('stats.grabsNote')}>
          {pipeline === undefined ? (
            <LoadingState>{t('stats.loading')}</LoadingState>
          ) : (
            <PipelineList
              rows={[
                { label: t('stats.grabs.grabbed'), value: pipeline.grabbed },
                { label: t('stats.grabs.imported'), value: pipeline.imported },
                { label: t('stats.grabs.downloading'), value: pipeline.downloading },
                { label: t('stats.grabs.failed'), value: pipeline.failed },
              ]}
            />
          )}
        </StatsPanel>
      </div>
    </div>
  );

  let body = content;
  if (overview.isPending) {
    body = <LoadingState>{t('stats.loading')}</LoadingState>;
  } else if (overview.isError) {
    body = <ErrorState onRetry={() => void overview.refetch()}>{t('stats.error')}</ErrorState>;
  } else if (modules.length === 0) {
    body = <EmptyState>{t('stats.noModules')}</EmptyState>;
  } else if (active !== 'all' && moduleQuery.isPending) {
    body = <LoadingState>{t('stats.loading')}</LoadingState>;
  } else if (active !== 'all' && moduleQuery.isError) {
    body = (
      <ErrorState onRetry={() => void moduleQuery.refetch()}>{t('stats.error')}</ErrorState>
    );
  }

  return (
    <div className="space-y-6 pt-6">
      <LibraryHeader
        title={t('stats.title')}
        label={t('stats.viewLabel')}
        // Separate, not the design's joined bar: five or more options must
        // wrap on a phone, and joined pills do not (#264).
        look="separate"
        views={views}
        value={active}
        onChange={setMedia}
      />
      {body}
    </div>
  );
}