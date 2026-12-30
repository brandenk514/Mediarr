import { useQueries, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  DISCOVER_FILTERS,
  unfitFilters,
  type DiscoverFilters,
  type DiscoverNamedDto,
  type DiscoverSeriesStatus,
  type DiscoverSort,
} from '@mediarr/shared';
import { api } from './api';
import { dateText } from './dates';
import type { VideoType } from './discover';

/**
 * The filters of the page with all titles of a kind (#523). They are text in
 * its address, with the same names as in the request to the server.
 */

export type FilterName = keyof DiscoverFilters;
/** A name with `undefined` takes that filter off. */
export type FilterChange = { [Name in FilterName]?: DiscoverFilters[Name] | undefined };

const FILTER_NAMES = Object.keys(DISCOVER_FILTERS.shape) as FilterName[];

/** Those that an address can have; what makes no sense there is left out. */
export function readFilters(type: VideoType, params: URLSearchParams): DiscoverFilters {
  const entries = FILTER_NAMES.flatMap((name) => {
    const text = params.get(name);
    const parsed = parseFilter(name, text ?? '');
    return text !== null && parsed.success && parsed.data !== undefined ? [[name, parsed.data]] : [];
  });
  return fitting(type, Object.fromEntries(entries) as DiscoverFilters);
}

/** One value of an address or a field. */
export function parseFilter(name: FilterName, text: string) {
  return DISCOVER_FILTERS.shape[name].safeParse(text);
}

/** Without what the server would refuse. */
export function fitting(type: VideoType, filters: DiscoverFilters): DiscoverFilters {
  const unfit = unfitFilters(type, filters);
  return Object.fromEntries(
    Object.entries(filters).filter(([name]) => !unfit.includes(name as FilterName)),
  );
}

/** As text, in the same order each time. */
export function filterEntries(filters: DiscoverFilters): [string, string][] {
  const values = new Map(Object.entries(filters));
  return FILTER_NAMES.flatMap((name) => {
    const value = values.get(name);
    return value === undefined ? [] : [[name, String(value)] as [string, string]];
  });
}

/** Without an undefined value, so that two equal choices look equal. */
export function changed(filters: DiscoverFilters, change: FilterChange): DiscoverFilters {
  return Object.fromEntries(
    Object.entries({ ...filters, ...change }).filter(([, value]) => value !== undefined),
  );
}

/** The order is none. */
export function withoutSort({ sort: _sort, ...filters }: DiscoverFilters): DiscoverFilters {
  return filters;
}

/** One option of a select: what it sets. */
export interface Preset {
  label: string;
  values: FilterChange;
}

export function isChosen(filters: DiscoverFilters, { values }: Preset): boolean {
  const current = new Map(Object.entries(filters));
  return Object.entries(values).every(([name, value]) => current.get(name) === value);
}

const FIRST_DECADE = 1950;

export function yearPresets(t: TFunction, thisYear: number): Preset[] {
  const years = (from: number, to: number) => ({ from: `${from}-01-01`, to: `${to}-12-31` });
  const presets: Preset[] = [thisYear, thisYear - 1].map((year) => ({
    label: String(year),
    values: years(year, year),
  }));
  for (let from = thisYear - (thisYear % 10); from >= FIRST_DECADE; from -= 10) {
    presets.push({ label: t('discover.filters.years', { from, to: from + 9 }), values: years(from, from + 9) });
  }
  presets.push({
    label: t('discover.filters.yearsBefore', { year: FIRST_DECADE }),
    values: { from: undefined, to: `${FIRST_DECADE - 1}-12-31` },
  });
  return presets;
}

/** Of a movie, or of one episode of a series. */
export function lengthPresets(t: TFunction, type: VideoType): Preset[] {
  return type === 'movie'
    ? [
        { label: t('discover.filters.length.underHour'), values: { minRuntime: undefined, maxRuntime: 59 } },
        { label: t('discover.filters.length.oneToTwoHours'), values: { minRuntime: 60, maxRuntime: 120 } },
        { label: t('discover.filters.length.overTwoHours'), values: { minRuntime: 121, maxRuntime: undefined } },
      ]
    : [
        { label: t('discover.filters.length.underHalfHour'), values: { minRuntime: undefined, maxRuntime: 29 } },
        { label: t('discover.filters.length.halfHourToHour'), values: { minRuntime: 30, maxRuntime: 60 } },
        { label: t('discover.filters.length.overHour'), values: { minRuntime: 61, maxRuntime: undefined } },
      ];
}

export function scorePresets(t: TFunction): Preset[] {
  return [6, 7, 8, 9].map((score) => ({
    label: t('discover.filters.scoreOrHigher', { score }),
    values: { minScore: score, maxScore: undefined },
  }));
}

/** Of the server too, when the address has none. */
export const DEFAULT_SORT: DiscoverSort = 'popularity.desc';

/** The server leaves out titles with few votes then, unless `minVotes` says otherwise. */
export function needsVotes({ minScore, maxScore, sort }: DiscoverFilters): boolean {
  return minScore !== undefined || maxScore !== undefined || sort?.startsWith('score.') === true;
}

export function sortOptions(t: TFunction): { sort: DiscoverSort; label: string }[] {
  return [
    { sort: 'popularity.desc', label: t('discover.sort.mostPopular') },
    { sort: 'popularity.asc', label: t('discover.sort.leastPopular') },
    { sort: 'date.desc', label: t('discover.sort.newest') },
    { sort: 'date.asc', label: t('discover.sort.oldest') },
    { sort: 'score.desc', label: t('discover.sort.highestScore') },
    { sort: 'score.asc', label: t('discover.sort.lowestScore') },
    { sort: 'title.asc', label: t('discover.sort.titleUp') },
    { sort: 'title.desc', label: t('discover.sort.titleDown') },
  ];
}

export function seriesStatuses(t: TFunction): { status: DiscoverSeriesStatus; label: string }[] {
  return [
    { status: 'returning', label: t('discover.seriesStatus.returning') },
    { status: 'planned', label: t('discover.seriesStatus.planned') },
    { status: 'in_production', label: t('discover.seriesStatus.inProduction') },
    { status: 'ended', label: t('discover.seriesStatus.ended') },
    { status: 'canceled', label: t('discover.seriesStatus.canceled') },
    { status: 'pilot', label: t('discover.seriesStatus.pilot') },
  ];
}

export type NamedKind = 'keyword' | 'studio' | 'network';

const nameKey = (kind: NamedKind, id: number) => ['discover', 'name', kind, id];

function loadName(kind: NamedKind, id: number): Promise<DiscoverNamedDto> {
  if (kind === 'keyword') return api.discoverKeyword(id);
  return kind === 'studio' ? api.discoverStudio(id) : api.discoverNetwork(id);
}

/** What the ids in the address are called; undefined until it is known. */
export function useNames({
  keywords = [],
  withoutKeywords = [],
  studio,
  network,
}: DiscoverFilters): (kind: NamedKind, id: number) => string | undefined {
  const wanted: { kind: NamedKind; id: number }[] = [
    ...[...new Set([...keywords, ...withoutKeywords])].map((id) => ({ kind: 'keyword' as const, id })),
    ...(studio === undefined ? [] : [{ kind: 'studio' as const, id: studio }]),
    ...(network === undefined ? [] : [{ kind: 'network' as const, id: network }]),
  ];
  const results = useQueries({
    queries: wanted.map(({ kind, id }) => ({
      queryKey: nameKey(kind, id),
      queryFn: () => loadName(kind, id),
      // They never change.
      staleTime: Infinity,
      retry: 1,
    })),
  });
  return (kind, id) =>
    results[wanted.findIndex((one) => one.kind === kind && one.id === id)]?.data?.name;
}

/** Keeps a name that is known already, so that its filter has it at once. */
export function useKeepName() {
  const queryClient = useQueryClient();
  return (kind: NamedKind, item: DiscoverNamedDto) =>
    queryClient.setQueryData(nameKey(kind, item.id), item);
}

/** One filter that is on, or both ends of a range. */
export interface ActiveFilter {
  key: string;
  label: string;
  /** What takes it off. */
  off: FilterChange;
}

function rangeText<T>(
  from: T | undefined,
  to: T | undefined,
  texts: { both: (from: T, to: T) => string; from: (from: T) => string; to: (to: T) => string },
): string | null {
  if (from !== undefined && to !== undefined) return texts.both(from, to);
  if (from !== undefined) return texts.from(from);
  return to === undefined ? null : texts.to(to);
}

export function activeFilters(
  t: TFunction,
  language: string,
  type: VideoType,
  filters: DiscoverFilters,
  names: {
    genre?: string;
    service?: string;
    language: (code: string) => string;
    named: (kind: NamedKind, id: number) => string | undefined;
  },
  thisYear: number,
): ActiveFilter[] {
  const active: ActiveFilter[] = [];
  const add = (key: string, label: string | null | undefined, off: FilterChange) => {
    if (label != null) active.push({ key, label, off });
  };
  const presetLabel = (presets: Preset[]) =>
    presets.find((preset) => isChosen(filters, preset))?.label;
  const { genre, from, to, minRuntime, maxRuntime, minScore, maxScore, minVotes } = filters;
  const { keywords = [], withoutKeywords = [], studio, network, service } = filters;

  if (genre !== undefined) add('genre', names.genre ?? t('discover.browse.genre'), { genre: undefined });
  const hasDates = from !== undefined || to !== undefined;
  add(
    'dates',
    (hasDates ? presetLabel(yearPresets(t, thisYear)) : null) ??
      rangeText(from, to, {
        both: (first, last) =>
          t('discover.filters.dates.both', { from: dateText(first, language), to: dateText(last, language) }),
        from: (first) => t('discover.filters.dates.from', { date: dateText(first, language) }),
        to: (last) => t('discover.filters.dates.to', { date: dateText(last, language) }),
      }),
    { from: undefined, to: undefined },
  );
  if (filters.language !== undefined) {
    add('language', names.language(filters.language), { language: undefined });
  }
  const hasLength = minRuntime !== undefined || maxRuntime !== undefined;
  add(
    'length',
    (hasLength ? presetLabel(lengthPresets(t, type)) : null) ??
      rangeText(minRuntime, maxRuntime, {
        both: (min, max) => t('discover.filters.length.both', { min, max }),
        from: (min) => t('discover.filters.length.from', { min }),
        to: (max) => t('discover.filters.length.to', { max }),
      }),
    { minRuntime: undefined, maxRuntime: undefined },
  );
  add(
    'score',
    rangeText(minScore, maxScore, {
      both: (min, max) => t('discover.filters.score.both', { min, max }),
      from: (min) => t('discover.filters.score.from', { min }),
      to: (max) => t('discover.filters.score.to', { max }),
    }),
    { minScore: undefined, maxScore: undefined },
  );
  if (minVotes !== undefined) {
    add('votes', t('discover.filters.votesAtLeast', { count: minVotes }), { minVotes: undefined });
  }
  if (service !== undefined) {
    add('service', names.service ?? t('discover.filters.service'), { service: undefined });
  }
  if (filters.rating !== undefined) {
    add('rating', t('discover.filters.rated', { rating: filters.rating }), { rating: undefined });
  }
  add(
    'status',
    seriesStatuses(t).find(({ status }) => status === filters.status)?.label,
    { status: undefined },
  );
  if (studio !== undefined) {
    add('studio', names.named('studio', studio) ?? t('discover.filters.studio'), { studio: undefined });
  }
  if (network !== undefined) {
    add('network', names.named('network', network) ?? t('discover.filters.network'), { network: undefined });
  }
  const unnamed = t('discover.filters.keyword');
  const less = (ids: number[], id: number) => {
    const left = ids.filter((other) => other !== id);
    return left.length === 0 ? undefined : left;
  };
  for (const id of keywords) {
    add(`keyword ${id}`, names.named('keyword', id) ?? unnamed, { keywords: less(keywords, id) });
  }
  for (const id of withoutKeywords) {
    add(
      `without ${id}`,
      t('discover.filters.without', { name: names.named('keyword', id) ?? unnamed }),
      { withoutKeywords: less(withoutKeywords, id) },
    );
  }
  return active;
}
