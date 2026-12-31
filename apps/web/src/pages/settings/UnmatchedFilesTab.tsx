// Settings > Unmatched files (#645, docs/design/settings-unmatched.webp): files
// that Mediarr found, but is not sure about. A library can start with thousands
// of them, so the page draws them bit by bit.
import { memo, useCallback, useDeferredValue, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import {
  UNMATCHED_LIST,
  type UnmatchedEntry,
  type UnmatchedList,
  type UnmatchedListDto,
} from '@mediarr/shared';
import { Button } from '../../components/Button';
import { SearchField } from '../../components/fields';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { TitleChooser } from '../../components/TitleChooser';
import { ViewPills } from '../../components/ViewPills';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { otherErrorText } from '../../lib/error-text';
import { useMark } from '../../lib/marks';
import { moduleLabel } from '../../lib/module-label';
import { usePageTitle } from '../../lib/page-title';
import {
  chooseMark,
  focusRowSoon,
  LIST_PARAM,
  MATCH_MARK,
  parseList,
  reasonText,
  refreshAfterMatch,
  SET_ASIDE_MARK,
  setAsideMark,
} from '../../lib/unmatched-files';
import { SettingsSection } from './SettingsSection';

const CHUNK = 50;
/** A short list needs no search of its own. */
const MIN_TO_FILTER = 10;
const FIRST_LIST = UNMATCHED_LIST.enum.tv;
const IGNORED = UNMATCHED_LIST.enum.ignored;
const NO_ENTRIES: UnmatchedEntry[] = [];

export default function UnmatchedFilesTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.unmatched'));
  const isAdmin = useAuth().user?.role === 'admin';
  if (!isAdmin) {
    return <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>;
  }
  return <Lists />;
}

const useList = (list: UnmatchedList, enabled = true) =>
  useQuery({
    queryKey: ['unmatched-files', list],
    queryFn: () => api.unmatchedFiles(list),
    enabled,
    // The counts are the same in every list, so the tabs stay while one loads.
    placeholderData: (previous: UnmatchedListDto | undefined) =>
      previous && { counts: previous.counts, entries: NO_ENTRIES },
  });

function Lists() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const asked = parseList(params.get(LIST_PARAM));
  // Without one in the address: the first that has files.
  const first = useList(FIRST_LIST, asked === null);
  const counts = first.data?.counts;
  const fallback = counts && UNMATCHED_LIST.options.find((list) => list !== IGNORED && counts[list] > 0);
  const list = asked ?? fallback ?? FIRST_LIST;
  const query = useList(list, asked !== null || counts !== undefined);
  const { data } = query;

  const labelOf = (one: UnmatchedList) => {
    const name = one === IGNORED ? t('unmatched.ignored') : moduleLabel(t, one);
    const files = data?.counts[one] ?? 0;
    return files === 0
      ? name
      : t('unmatched.tab', { name, files: files.toLocaleString(i18n.language) });
  };

  return (
    <SettingsSection title={t('settings.sections.unmatched')} description={t('unmatched.intro')}>
      {data === undefined ? (
        query.isError || first.isError ? (
          <ErrorState
            onRetry={() => void (query.isError ? query : first).refetch()}
            isRetrying={query.isFetching || first.isFetching}
          >
            {t('unmatched.error')}
          </ErrorState>
        ) : (
          <LoadingState>{t('unmatched.loading')}</LoadingState>
        )
      ) : (
        <>
          <ViewPills
            look="separate"
            label={t('unmatched.lists')}
            views={UNMATCHED_LIST.options.map((id) => ({ id, label: labelOf(id) }))}
            value={list}
            onChange={(next) => setParams({ [LIST_PARAM]: next }, { replace: true })}
          />
          {query.isError ? (
            <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
              {t('unmatched.error')}
            </ErrorState>
          ) : query.isPlaceholderData ? (
            <LoadingState>{t('unmatched.loading')}</LoadingState>
          ) : (
            <Entries key={list} list={list} entries={data.entries} />
          )}
        </>
      )}
    </SettingsSection>
  );
}

const keyOf = ({ fileIds }: UnmatchedEntry) => fileIds[0]!;
const countFiles = (entries: readonly UnmatchedEntry[]) =>
  entries.reduce((sum, { fileIds }) => sum + fileIds.length, 0);

function Entries({ list, entries }: { list: UnmatchedList; entries: UnmatchedEntry[] }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [isMatching, setMatching] = useState(false);
  const [shown, setShown] = useState(CHUNK);
  const listRef = useRef<HTMLUListElement>(null);
  const topRef = useRef<HTMLDivElement>(null);

  const words = useDeferredValue(filter).trim().toLowerCase();
  const found = useMemo(
    () =>
      words === ''
        ? entries
        : entries.filter(({ name, path }) => `${path}/${name}`.toLowerCase().includes(words)),
    [entries, words],
  );
  const foundFiles = useMemo(() => countFiles(found), [found]);
  // What is out of sight is not acted on.
  const chosen = useMemo(
    () => found.filter((entry) => selected.has(keyOf(entry))),
    [found, selected],
  );
  const isIgnored = list === IGNORED;
  // A name that is not valid text cannot be opened, whatever title it gets.
  const matchable = chosen.filter(({ reason }) => reason !== 'name_not_utf8');
  const chosenIds = chosen.flatMap(({ fileIds }) => fileIds);
  const isAll = chosen.length > 0 && chosen.length === found.length;

  const toggle = useCallback((key: string, isOn: boolean) => {
    setSelected((before) => {
      const next = new Set(before);
      if (isOn) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const toggleOpen = useCallback(
    (key: string) => setOpen((before) => (before === key ? null : key)),
    [],
  );
  const close = useCallback(() => setOpen(null), []);
  const clear = () => {
    setSelected(new Set());
    setMatching(false);
  };
  const setAside = useSetAside(SET_ASIDE_MARK, isIgnored);

  if (entries.length === 0) {
    return (
      <EmptyState>{isIgnored ? t('unmatched.noneIgnored') : t('unmatched.none')}</EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      {/* A filter that is set can still be cleared once few files are left. */}
      {(entries.length >= MIN_TO_FILTER || filter !== '') && (
        <SearchField
          label={t('unmatched.filter')}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setShown(CHUNK);
          }}
          className="max-w-md"
        />
      )}
      {found.length === 0 ? (
        <EmptyState>{t('list.nothingMatches', { query: filter.trim() })}</EmptyState>
      ) : (
        <div ref={topRef} className="space-y-3">
          <div
            className={`flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 ${
              // What acts on the selection stays in reach further down the list.
              chosen.length > 0 ? 'sticky top-0 z-10 bg-canvas py-2' : ''
            }`}
          >
            <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3.5 font-semibold">
              <Checkbox
                checked={isAll}
                isPartly={chosen.length > 0 && !isAll}
                onChange={(isOn) => {
                  if (isOn) setSelected(new Set(found.map(keyOf)));
                  else clear();
                }}
              />
              {chosen.length === 0
                ? t('unmatched.selectAll', { count: foundFiles })
                : t('unmatched.selected', { count: chosenIds.length })}
            </label>
            {chosen.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {!isIgnored && matchable.length > 0 && (
                  <Button
                    variant="accent"
                    data-mark={MATCH_MARK}
                    aria-expanded={isMatching}
                    onClick={() => {
                      setMatching(!isMatching);
                      // It opens above the list.
                      if (!isMatching) topRef.current?.scrollIntoView?.();
                    }}
                  >
                    {t('unmatched.matchToOne')}
                  </Button>
                )}
                <Button {...setAside(chosenIds, null, clear)}>
                  {isIgnored ? t('unmatched.stopIgnoring') : t('unmatched.ignore')}
                </Button>
              </div>
            )}
          </div>
          {isMatching && !isIgnored && matchable.length > 0 && (
            <TitleChooser
              heading="h3"
              module={list}
              fileIds={matchable.flatMap(({ fileIds }) => fileIds)}
              mark={MATCH_MARK}
              onMatched={clear}
            />
          )}
          <ul ref={listRef} className="border-t border-line">
            {found.slice(0, shown).map((entry) => (
              <EntryRow
                key={keyOf(entry)}
                entry={entry}
                isIgnored={isIgnored}
                isSelected={selected.has(keyOf(entry))}
                isOpen={open === keyOf(entry)}
                onSelect={toggle}
                onToggle={toggleOpen}
                onDone={close}
              />
            ))}
          </ul>
          {found.length > shown && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button
                onClick={() => {
                  setShown(shown + CHUNK);
                  focusRowSoon(() => listRef.current, shown);
                }}
              >
                {t('unmatched.showMore')}
              </Button>
              <p className="text-[15px] text-ink-muted">
                {t('unmatched.showing', { shown, count: found.length })}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Ignore, or stop ignoring: each is the other's Undo. */
function useSetAside(mark: string, isIgnored: boolean) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const button = useMark(mark, {
    refresh: () => refreshAfterMatch(queryClient),
    errorText: (error) => otherErrorText(t, error),
  });
  return (fileIds: string[], name: string | null, onSaved?: () => void) => {
    const count = fileIds.length;
    const text = isIgnored
      ? name === null
        ? t('unmatched.nowBack', { count })
        : t('unmatched.nowBackNamed', { name })
      : name === null
        ? t('unmatched.nowIgnored', { count })
        : t('unmatched.nowIgnoredNamed', { name });
    return button({
      text,
      save: async () => {
        await (isIgnored ? api.stopIgnoringFiles(fileIds) : api.ignoreFiles(fileIds));
        onSaved?.();
        return () => (isIgnored ? api.ignoreFiles(fileIds) : api.stopIgnoringFiles(fileIds));
      },
    });
  };
}

function Checkbox({
  checked,
  isPartly = false,
  label,
  onChange,
}: {
  checked: boolean;
  /** Some, but not all. */
  isPartly?: boolean;
  /** Without one, it is in a `label`. */
  label?: string;
  onChange: (isOn: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      ref={(input) => {
        if (input !== null) input.indeterminate = isPartly;
      }}
      checked={checked}
      aria-label={label}
      onChange={(event) => onChange(event.target.checked)}
      className="size-5 shrink-0 cursor-pointer accent-accent"
    />
  );
}

const EntryRow = memo(function EntryRow({
  entry,
  isIgnored,
  isSelected,
  isOpen,
  onSelect,
  onToggle,
  onDone,
}: {
  entry: UnmatchedEntry;
  isIgnored: boolean;
  isSelected: boolean;
  isOpen: boolean;
  onSelect: (key: string, isOn: boolean) => void;
  onToggle: (key: string) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { module, fileIds, name, path, fileNames, reason } = entry;
  const key = keyOf(entry);
  const mark = chooseMark(key);
  const setAside = useSetAside(setAsideMark(key), isIgnored);
  const more = fileIds.length - fileNames.length;
  return (
    <li className="border-b border-line py-3.5">
      <div className="flex gap-3.5">
        <span className="pt-3">
          <Checkbox
            checked={isSelected}
            label={t('unmatched.selectNamed', { name })}
            onChange={(isOn) => onSelect(key, isOn)}
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-2.5">
          <div className="min-w-0 flex-[1_1_16rem] wrap-anywhere">
            <p className="font-semibold">{name}</p>
            <code className="block text-[15px] text-ink-soft">{path}</code>
            {isIgnored ? (
              <p className="text-[15px] text-ink-muted">{moduleLabel(t, module)}</p>
            ) : (
              <p className="text-[15px] text-accent-ink">{reasonText(t, module, reason)}</p>
            )}
          </div>
          <span className="text-[15px] text-ink-soft">
            {t('unmatched.files', { count: fileIds.length })}
          </span>
          <div className="flex flex-wrap gap-2">
            {!isIgnored && reason !== 'name_not_utf8' && (
              <Button
                data-mark={mark}
                aria-expanded={isOpen}
                aria-label={
                  isOpen
                    ? t('unmatched.closeNamed', { name })
                    : t('unmatched.chooseTitleNamed', { name })
                }
                onClick={() => onToggle(key)}
              >
                {isOpen ? t('unmatched.close') : t('unmatched.chooseTitle')}
              </Button>
            )}
            <Button
              {...setAside(fileIds, name)}
              aria-label={
                isIgnored
                  ? t('unmatched.stopIgnoringNamed', { name })
                  : t('unmatched.ignoreNamed', { name })
              }
            >
              {isIgnored ? t('unmatched.stopIgnoring') : t('unmatched.ignore')}
            </Button>
          </div>
        </div>
      </div>
      {isOpen && (
        <div className="mt-3 space-y-3">
          {fileIds.length > 1 && (
            <ul className="pl-8.5 text-[15px] text-ink-soft wrap-anywhere">
              {fileNames.map((fileName, index) => (
                // Two discs of an album can have a file of the same name.
                <li key={index}>{fileName}</li>
              ))}
              {more > 0 && <li>{t('unmatched.moreFiles', { count: more })}</li>}
            </ul>
          )}
          <TitleChooser
            heading="h3"
            module={module}
            fileIds={fileIds}
            mark={mark}
            asksEpisode={reason === 'no_episode_number'}
            onMatched={onDone}
          />
        </div>
      )}
    </li>
  );
});
