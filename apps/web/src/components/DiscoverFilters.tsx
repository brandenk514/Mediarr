import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DISCOVER_SCORED_VOTES,
  type DiscoverFilters,
  type DiscoverGenreDto,
  type DiscoverNamedDto,
  type DiscoverRatingsDto,
  type DiscoverServicesDto,
} from '@mediarr/shared';
import { useNameSearch, type VideoType } from '../lib/discover';
import {
  DEFAULT_SORT,
  isChosen,
  lengthPresets,
  needsVotes,
  parseFilter,
  scorePresets,
  seriesStatuses,
  sortOptions,
  useKeepName,
  yearPresets,
  type ActiveFilter,
  type FilterChange,
  type Preset,
} from '../lib/discover-filters';
import {
  languageList,
  originalLanguageName,
  originalLanguages,
  regionName,
  useDiscoverPreferences,
} from '../lib/discover-settings';
import { TYPING_PAUSE_MS } from '../lib/list-params';
import { watchFocus } from '../lib/lost-focus';
import { SearchField, SelectField, TextField } from './fields';
import { CloseIcon } from './icons';

/** The filters of the page with all titles of a kind (#523). */

interface FilterProps {
  type: VideoType;
  filters: DiscoverFilters;
  /** False when it doesn't fit the other filters; nothing has changed then. */
  onChange: (change: FilterChange) => boolean;
}

/** The values of the options, which nobody sees. */
const ANY = '';
const CUSTOM = 'custom';

/** A choice of ranges. One that was set in another way shows as "Other". */
function PresetSelect({
  label,
  anyLabel,
  presets,
  isSet,
  filters,
  off,
  onChange,
}: {
  label: string;
  anyLabel: string;
  presets: Preset[];
  isSet: boolean;
  off: FilterChange;
} & Pick<FilterProps, 'filters' | 'onChange'>) {
  const { t } = useTranslation();
  const chosen = presets.findIndex((preset) => isChosen(filters, preset));
  const isCustom = isSet && chosen === -1;
  return (
    <SelectField
      label={label}
      value={!isSet ? ANY : isCustom ? CUSTOM : String(chosen)}
      onChange={({ target }) =>
        onChange(target.value === ANY ? off : (presets[Number(target.value)]?.values ?? {}))
      }
    >
      <option value={ANY}>{anyLabel}</option>
      {isCustom && <option value={CUSTOM}>{t('discover.filters.custom')}</option>}
      {presets.map((preset, index) => (
        <option key={preset.label} value={index}>
          {preset.label}
        </option>
      ))}
    </SelectField>
  );
}

/** The filters that are always there, and the order. */
export function MainFilters({
  type,
  filters,
  genres,
  services,
  onChange,
}: FilterProps & { genres: DiscoverGenreDto[]; services: DiscoverServicesDto | undefined }) {
  const { t, i18n } = useTranslation();
  const preferences = useDiscoverPreferences().data;
  const settingsLanguages = preferences?.own.languages ?? preferences?.defaults.languages ?? [];
  const [languages] = useState(() =>
    originalLanguages(i18n.language, filters.language === undefined ? [] : [filters.language]),
  );
  const { genre, language, service } = filters;
  const isKnown = services?.services.some(({ id }) => id === service);

  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(9.75rem,calc(50%-0.5rem)),1fr))] gap-3.5">
      {genres.length > 0 && (
        <SelectField
          label={t('discover.browse.genre')}
          value={genres.some(({ id }) => id === genre) ? genre : ANY}
          onChange={({ target }) =>
            onChange({ genre: target.value === ANY ? undefined : Number(target.value) })
          }
        >
          <option value={ANY}>{t('discover.browse.anyGenre')}</option>
          {genres.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </SelectField>
      )}
      <PresetSelect
        label={t('discover.filters.year')}
        anyLabel={t('discover.filters.anyYear')}
        presets={yearPresets(t, new Date().getFullYear())}
        isSet={filters.from !== undefined || filters.to !== undefined}
        filters={filters}
        off={{ from: undefined, to: undefined }}
        onChange={onChange}
      />
      <SelectField
        label={t('discover.filters.language')}
        value={language ?? ANY}
        onChange={({ target }) => onChange({ language: target.value || undefined })}
      >
        {/* The languages in the settings still count then, so "any" would be wrong. */}
        <option value={ANY}>
          {settingsLanguages.length === 0
            ? t('discover.filters.anyLanguage')
            : settingsLanguages.length <= 2
              ? languageList(settingsLanguages, i18n.language)
              : t('discover.filters.languageFromSettings')}
        </option>
        {languages.map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
        {language !== undefined && !languages.some(({ code }) => code === language) && (
          <option value={language}>{originalLanguageName(language, i18n.language)}</option>
        )}
      </SelectField>
      <PresetSelect
        label={t('discover.filters.length.label')}
        anyLabel={t('discover.filters.anyLength')}
        presets={lengthPresets(t, type)}
        isSet={filters.minRuntime !== undefined || filters.maxRuntime !== undefined}
        filters={filters}
        off={{ minRuntime: undefined, maxRuntime: undefined }}
        onChange={onChange}
      />
      <PresetSelect
        label={t('discover.filters.score.label')}
        anyLabel={t('discover.filters.anyScore')}
        presets={scorePresets(t)}
        isSet={filters.minScore !== undefined || filters.maxScore !== undefined}
        filters={filters}
        off={{ minScore: undefined, maxScore: undefined }}
        onChange={onChange}
      />
      <SelectField
        label={t('discover.filters.service')}
        value={service ?? ANY}
        onChange={({ target }) =>
          onChange({ service: target.value === ANY ? undefined : Number(target.value) })
        }
      >
        <option value={ANY}>{t('discover.filters.anywhere')}</option>
        {service !== undefined && !isKnown && (
          <option value={service}>{t('discover.filters.custom')}</option>
        )}
        {services && services.services.length > 0 && (
          <optgroup
            label={t('discover.filters.serviceRegion', {
              region: regionName(services.region, i18n.language),
            })}
          >
            {services.services.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </optgroup>
        )}
      </SelectField>
      <SelectField
        label={t('discover.filters.sort')}
        value={filters.sort ?? DEFAULT_SORT}
        onChange={({ target }) => {
          const chosen = sortOptions(t).find(({ sort }) => sort === target.value)?.sort;
          onChange({ sort: chosen === DEFAULT_SORT ? undefined : chosen });
        }}
      >
        {sortOptions(t).map(({ sort, label }) => (
          <option key={sort} value={sort}>
            {label}
          </option>
        ))}
      </SelectField>
    </div>
  );
}

type RangeName = 'from' | 'to' | 'minRuntime' | 'maxRuntime' | 'minScore' | 'maxScore';

/**
 * One end of a range, which counts once the field is left or Enter is pressed:
 * every digit on the way there would be another list.
 */
function RangeEnd({
  name,
  label,
  isDate = false,
  invalidText,
  filters,
  onChange,
}: Omit<FilterProps, 'type'> & {
  name: RangeName;
  label: string;
  /** Otherwise a number. */
  isDate?: boolean;
  /** For something that is no such value. */
  invalidText: string;
}) {
  const { t } = useTranslation();
  const value = String(new Map(Object.entries(filters)).get(name) ?? '');
  const [text, setText] = useState(value);
  const [error, setError] = useState<string>();
  // The filter was changed somewhere else, such as with its button.
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue) {
    setLastValue(value);
    setText(value);
    setError(undefined);
  }

  function commit(input: HTMLInputElement) {
    // The browser says "" for half a date.
    if (input.validity.badInput) {
      setError(invalidText);
      return;
    }
    // "7,5" is how many languages write it.
    const entered = input.value.trim().replace(',', '.');
    const parsed = entered === '' ? undefined : parseFilter(name, entered);
    if (parsed && !parsed.success) {
      setError(invalidText);
      return;
    }
    const isSame = String(parsed?.data ?? '') === value;
    const fits = isSame || onChange({ [name]: parsed?.data });
    setError(fits ? undefined : t('discover.filters.invalid.order'));
  }

  return (
    <TextField
      type={isDate ? 'date' : 'text'}
      inputMode={isDate ? undefined : 'decimal'}
      label={label}
      error={error}
      value={text}
      onChange={({ target }) => setText(target.value)}
      onBlur={({ target }) => commit(target)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit(event.currentTarget);
      }}
    />
  );
}

/** Finds a keyword or a studio by name. What is chosen shows among the filters in use. */
function NamePicker({
  kind,
  label,
  chosen,
  onPick,
}: {
  kind: 'keyword' | 'studio';
  label: string;
  /** Left out of what is found. */
  chosen: number[];
  onPick: (item: DiscoverNamedDto) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const search = useNameSearch(kind, query);
  const isOpen = text.trim() !== '';
  const isCurrent = query === text.trim() && search.data !== undefined;
  const found = isCurrent ? search.data.items.filter(({ id }) => !chosen.includes(id)) : [];

  function status(): string {
    if (search.isError && query === text.trim()) return t('discover.filters.names.error');
    if (!isCurrent) return t('discover.filters.names.searching');
    return found.length === 0
      ? t('discover.filters.names.empty')
      : t('discover.filters.names.found', { count: found.length });
  }

  return (
    <div ref={box} className="min-w-0 space-y-1.5">
      <span aria-hidden="true" className="block text-[15px] font-medium text-ink-soft">
        {label}
      </span>
      <SearchField
        label={label}
        placeholder=""
        maxLength={100}
        value={text}
        onChange={({ target }) => setText(target.value)}
      />
      <p role="status" className={isOpen ? 'text-sm text-ink-muted' : 'sr-only'}>
        {isOpen && status()}
      </p>
      {isOpen && found.length > 0 && (
        <ul className="max-h-56 overflow-y-auto rounded-md border border-line">
          {found.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  onPick(item);
                  setText('');
                  setQuery('');
                  // The button is gone now.
                  box.current?.querySelector('input')?.focus();
                }}
                className="min-h-11 w-full cursor-pointer px-3.5 py-2 text-left text-base text-ink wrap-anywhere hover:bg-control focus-visible:-outline-offset-2"
              >
                {item.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const VOTES = [10, 100, 500, 1000, 5000];

/** Those behind "More filters". */
export function MoreFilters({
  id,
  ratings,
  type,
  filters,
  onChange,
}: FilterProps & { id: string; ratings: DiscoverRatingsDto | undefined }) {
  const { t, i18n } = useTranslation();
  const keepName = useKeepName();
  const { minVotes, keywords = [], withoutKeywords = [] } = filters;
  const isMovie = type === 'movie';
  const range = { filters, onChange };
  const dates = {
    ...range,
    isDate: true,
    invalidText: t('discover.filters.invalid.date'),
  };
  const minutes = {
    ...range,
    invalidText: t('discover.filters.invalid.minutes'),
  };
  const scores = { ...minutes, invalidText: t('discover.filters.invalid.score') };
  const votes = [...new Set([...VOTES, ...(minVotes === undefined ? [] : [minVotes])])].sort(
    (a, b) => a - b,
  );
  const add = (ids: number[], item: DiscoverNamedDto) => {
    keepName('keyword', item);
    return [...ids, item.id].sort((a, b) => a - b);
  };

  return (
    <section
      id={id}
      aria-label={t('discover.filters.more')}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(14rem,100%),1fr))] items-start gap-x-3.5 gap-y-5 rounded-lg border border-line p-4 sm:p-5"
    >
      <RangeEnd
        {...dates}
        name="from"
        label={isMovie ? t('discover.filters.releasedFrom') : t('discover.filters.firstAiredFrom')}
      />
      <RangeEnd
        {...dates}
        name="to"
        label={isMovie ? t('discover.filters.releasedTo') : t('discover.filters.firstAiredTo')}
      />
      <RangeEnd {...minutes} name="minRuntime" label={t('discover.filters.minLength')} />
      <RangeEnd {...minutes} name="maxRuntime" label={t('discover.filters.maxLength')} />
      <RangeEnd {...scores} name="minScore" label={t('discover.filters.minScore')} />
      <RangeEnd {...scores} name="maxScore" label={t('discover.filters.maxScore')} />
      <SelectField
        label={t('discover.filters.votes')}
        value={minVotes ?? ANY}
        onChange={({ target }) =>
          onChange({ minVotes: target.value === ANY ? undefined : Number(target.value) })
        }
      >
        <option value={ANY}>
          {needsVotes(filters)
            ? t('discover.filters.votesDefault', { votes: DISCOVER_SCORED_VOTES })
            : t('discover.filters.anyVotes')}
        </option>
        {votes.map((count) => (
          <option key={count} value={count}>
            {t('discover.filters.votesAtLeast', { count })}
          </option>
        ))}
      </SelectField>
      {isMovie && ratings && ratings.ratings.length > 0 && (
        <SelectField
          label={t('discover.filters.rating')}
          hint={t('discover.filters.ratingRegion', {
            region: regionName(ratings.region, i18n.language),
          })}
          value={filters.rating ?? ANY}
          onChange={({ target }) => onChange({ rating: target.value || undefined })}
        >
          <option value={ANY}>{t('discover.filters.any')}</option>
          {ratings.ratings.map((rating) => (
            <option key={rating} value={rating}>
              {rating}
            </option>
          ))}
        </SelectField>
      )}
      {!isMovie && (
        <SelectField
          label={t('discover.filters.status')}
          value={filters.status ?? ANY}
          onChange={({ target }) =>
            onChange({
              status: seriesStatuses(t).find(({ status }) => status === target.value)?.status,
            })
          }
        >
          <option value={ANY}>{t('discover.filters.anyStatus')}</option>
          {seriesStatuses(t).map(({ status, label }) => (
            <option key={status} value={status}>
              {label}
            </option>
          ))}
        </SelectField>
      )}
      <NamePicker
        kind="studio"
        label={t('discover.filters.studioFind')}
        chosen={filters.studio === undefined ? [] : [filters.studio]}
        onPick={(item) => {
          keepName('studio', item);
          onChange({ studio: item.id });
        }}
      />
      <NamePicker
        kind="keyword"
        label={t('discover.filters.keywordFind')}
        chosen={[...keywords, ...withoutKeywords]}
        onPick={(item) => onChange({ keywords: add(keywords, item) })}
      />
      <NamePicker
        kind="keyword"
        label={t('discover.filters.keywordWithout')}
        chosen={[...keywords, ...withoutKeywords]}
        onPick={(item) => onChange({ withoutKeywords: add(withoutKeywords, item) })}
      />
    </section>
  );
}

/** One button for each filter that is on, which takes it off, and one for all. */
export function ActiveFilters({
  active,
  onRemove,
  onClear,
  nextFocus,
}: {
  active: ActiveFilter[];
  onRemove: (change: FilterChange) => unknown;
  onClear: () => void;
  /** Gets the focus when no filter is left. */
  nextFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const list = useRef<HTMLDivElement>(null);
  if (active.length === 0) return null;

  const keepFocus = (button: HTMLElement, change: () => unknown) => {
    const keep = watchFocus(button);
    change();
    void keep(
      () => list.current?.querySelector('button'),
      () => nextFocus.current,
    );
  };
  return (
    <div
      ref={list}
      role="group"
      aria-labelledby={labelId}
      className="flex min-w-0 flex-wrap items-center gap-2"
    >
      <span id={labelId} className="sr-only">
        {t('discover.filters.active')}
      </span>
      {active.map(({ key, label, off }) => (
        <button
          key={key}
          type="button"
          aria-label={t('discover.filters.remove', { name: label })}
          onClick={({ currentTarget }) => keepFocus(currentTarget, () => onRemove(off))}
          className="inline-flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-full bg-control px-4 py-2 text-left text-[15px] font-semibold text-ink hover:bg-line-control/50 motion-safe:transition-colors"
        >
          <span className="min-w-0 wrap-anywhere">{label}</span>
          <CloseIcon />
        </button>
      ))}
      <button
        type="button"
        onClick={({ currentTarget }) => keepFocus(currentTarget, onClear)}
        className="min-h-11 cursor-pointer rounded-md px-2 text-[15px] font-semibold text-accent-ink hover:underline"
      >
        {t('discover.filters.clear')}
      </button>
    </div>
  );
}
