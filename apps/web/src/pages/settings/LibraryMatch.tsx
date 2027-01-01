// Matching an older library to the media folders (#648), at the top of
// Infrastructure: a check that changes nothing, the matching, and then what it
// did, until an admin starts the automatic searches.
import { useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type {
  LibraryMatchCheck,
  LibraryMatchDto,
  LibraryMatchModule,
  MatchedModule,
} from '@mediarr/shared';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ErrorMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { TitleLink } from '../../components/TitleLink';
import { api } from '../../lib/api';
import {
  foundText,
  LIBRARY_MATCH_KEY,
  missingFactsText,
  problemText,
  MATCHED_KIND,
  matchErrorText,
  useLibraryMatch,
} from '../../lib/library-match';
import { useMediaFolders } from '../../lib/library-scans';
import { moduleLabel } from '../../lib/module-label';
import { titleAddress } from '../../lib/titles';
import { RowStatus, SettingsRow, SettingsSection } from './SettingsSection';

const CHECK_KEY = ['library-match-check'];

/** Afterwards every list of titles may show other ones. */
function useLibraryChange(change: () => Promise<LibraryMatchDto>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: change,
    async onSuccess(match) {
      queryClient.removeQueries({ queryKey: CHECK_KEY });
      queryClient.setQueryData(LIBRARY_MATCH_KEY, match);
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] !== LIBRARY_MATCH_KEY[0],
      });
    },
    // It may be done all the same, when only the answer got lost.
    onError: () => queryClient.invalidateQueries({ queryKey: LIBRARY_MATCH_KEY }),
  });
}

/** Shown while there is something to do: the matching, or looking at its result. */
export function LibraryMatch() {
  const { data } = useLibraryMatch();
  const ref = useRef<HTMLDivElement>(null);
  const isBefore = data?.step === 'match';
  const result = data?.step === 'review' ? data.result : null;
  if (!isBefore && result === null) return null;
  return (
    // Gets the focus afterwards, when the button that had it is gone.
    <div ref={ref} tabIndex={-1} className="outline-none">
      {isBefore && <BeforeMatch focusAfter={ref} />}
      {result !== null && <MatchResult result={result} />}
    </div>
  );
}

type FocusTarget = RefObject<HTMLElement | null>;

function BeforeMatch({ focusAfter }: { focusAfter: FocusTarget }) {
  const { t } = useTranslation();
  const check = useQuery({
    queryKey: CHECK_KEY,
    queryFn: api.checkLibraryMatch,
    // It reads the whole library, so only when somebody presses the button.
    enabled: false,
  });
  return (
    <SettingsSection
      title={t('settings.infrastructure.match.title')}
      description={t('settings.infrastructure.match.description')}
    >
      {check.data !== undefined && <CheckResult check={check.data} />}
      {check.isError && !check.isFetching && (
        <ErrorState onRetry={() => void check.refetch()}>
          {t('settings.infrastructure.match.check.error')}
        </ErrorState>
      )}
      {check.isFetching && (
        <LoadingState>{t('settings.infrastructure.match.check.running')}</LoadingState>
      )}
      <div className="flex flex-wrap gap-2.5">
        {check.data !== undefined && (
          <MatchButton check={check.data} isStale={check.isFetching} focusAfter={focusAfter} />
        )}
        {!check.isError && (
          <Button
            variant={check.data === undefined ? 'accent' : 'neutral'}
            aria-disabled={check.isFetching}
            onClick={() => {
              if (!check.isFetching) void check.refetch();
            }}
          >
            {check.data === undefined
              ? t('settings.infrastructure.match.check.start')
              : t('settings.infrastructure.match.check.again')}
          </Button>
        )}
      </div>
    </SettingsSection>
  );
}

function CheckResult({ check: { modules, folders, problems } }: { check: LibraryMatchCheck }) {
  const { t } = useTranslation();
  const pathsOf = (module: MatchedModule) =>
    folders.filter(({ moduleId }) => moduleId === module).map(({ path }) => path);
  if (modules.length === 0) {
    return (
      <p role="status" className="text-[15px]">
        {t('settings.infrastructure.match.check.nothing')}
      </p>
    );
  }
  const isBlocked = problems.some(({ isBlocking }) => isBlocking);
  return (
    <>
      {problems.length > 0 && (
        <div
          role="status"
          className={`space-y-2 rounded-lg px-5 py-4 ${isBlocked ? 'bg-problem-surface' : 'bg-accent-surface'}`}
        >
          <p className={`font-semibold ${isBlocked ? 'text-problem' : ''}`}>
            {isBlocked
              ? t('settings.infrastructure.match.problemsBlocking')
              : t('settings.infrastructure.match.problemsToConfirm')}
          </p>
          <ul className="list-disc space-y-1.5 pl-5 text-[15px]">
            {problems.map((problem) => (
              <li
                key={`${problem.code} ${problem.moduleId} ${problem.path}`}
                className="wrap-anywhere"
              >
                {problemText(t, problem, pathsOf(problem.moduleId))}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="border-b border-line">
        {modules.map((module) => (
          <ModuleRow
            key={module.moduleId}
            module={module}
            facts={[
              module.newFiles > 0 &&
                t('settings.infrastructure.match.newFiles', { count: module.newFiles }),
              module.unidentified > 0 &&
                t('settings.infrastructure.match.unidentified', { count: module.unidentified }),
              module.waiting > 0 &&
                t('settings.infrastructure.match.waiting', { count: module.waiting }),
            ]}
          />
        ))}
      </div>
      {folders.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-base font-semibold">
            {t('settings.infrastructure.match.check.folders')}
          </h3>
          <ul className="space-y-2 text-sm text-ink-muted">
            {folders.map(({ moduleId, path, files, found, mediaFolder }) => (
              <li key={`${moduleId} ${path}`} className="wrap-anywhere">
                <code className="block text-ink">{path}</code>
                {mediaFolder === null
                  ? t('settings.infrastructure.match.check.folderNotFound', { count: files })
                  : t('settings.infrastructure.match.check.folderFound', {
                      found,
                      total: files,
                      mediaFolder,
                    })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** One media type: how much of it was found, and the titles that have no file. */
function ModuleRow({
  module: { moduleId, files, matched, missing },
  facts = [],
}: {
  module: Pick<LibraryMatchModule, 'moduleId' | 'files' | 'matched' | 'missing'>;
  facts?: (string | false)[];
}) {
  const { t } = useTranslation();
  const more = missing.titles - missing.items.length;
  return (
    <SettingsRow
      title={moduleLabel(t, moduleId)}
      meta={
        <>
          <p>{foundText(t, moduleId, { found: matched, count: files })}</p>
          {facts.map((fact) => fact !== false && <p key={fact}>{fact}</p>)}
        </>
      }
      status={
        matched === files ? (
          <RowStatus tone="good">{t('settings.infrastructure.match.status.allFound')}</RowStatus>
        ) : matched === 0 ? (
          <RowStatus tone="problem">{t('settings.infrastructure.match.status.nothing')}</RowStatus>
        ) : (
          <RowStatus tone="attention">
            {t('settings.infrastructure.match.status.missing', { count: missing.titles })}
          </RowStatus>
        )
      }
    >
      {missing.items.length > 0 && (
        <details className="mt-2 text-[15px]">
          <summary className="w-fit cursor-pointer py-1.5 text-ink-soft">
            {t('settings.infrastructure.match.missing.show', { count: missing.titles })}
          </summary>
          <ul className="mt-1 max-h-80 space-y-1.5 overflow-y-auto pr-2">
            {missing.items.map((title) => (
              <li key={title.id} className="wrap-anywhere">
                <TitleLink
                  to={titleAddress(MATCHED_KIND[moduleId], title.id)}
                  className="underline underline-offset-3"
                >
                  {title.title}
                </TitleLink>{' '}
                <span className="text-sm text-ink-muted">{missingFactsText(t, moduleId, title)}</span>
              </li>
            ))}
            {more > 0 && (
              <li className="text-ink-muted">
                {t('settings.infrastructure.match.missing.more', { count: more })}
              </li>
            )}
          </ul>
        </details>
      )}
    </SettingsRow>
  );
}

function MatchButton({
  check,
  isStale,
  focusAfter,
}: {
  check: LibraryMatchCheck;
  isStale: boolean;
  focusAfter: FocusTarget;
}) {
  const { t } = useTranslation();
  const hasProblems = check.problems.length > 0;
  const missing = check.modules.reduce((sum, module) => sum + module.missing.titles, 0);
  const { findsNothing } = check;
  const change = useLibraryChange(() =>
    api.matchLibrary({ acceptMissing: hasProblems, acceptNothingFound: findsNothing }),
  );
  if (check.problems.some(({ isBlocking }) => isBlocking)) return null;
  return (
    <ConfirmButton
      // Mounting the folder is the better way out, so this is not the main button.
      variant={findsNothing ? undefined : 'accent'}
      label={
        findsNothing
          ? t('settings.infrastructure.match.confirm.withoutFiles')
          : t('settings.infrastructure.match.confirm.action')
      }
      title={
        findsNothing
          ? t('settings.infrastructure.match.confirm.withoutFilesTitle')
          : t('settings.infrastructure.match.confirm.title')
      }
      confirmLabel={
        findsNothing
          ? t('settings.infrastructure.match.confirm.withoutFiles')
          : hasProblems
            ? t('settings.infrastructure.match.confirm.accept')
            : t('settings.infrastructure.match.confirm.action')
      }
      isDisabled={isStale}
      focusAfter={focusAfter}
      change={change}
    >
      {missing > 0 && (
        <strong className="mb-2 block text-ink">
          {t('settings.infrastructure.match.confirm.missing', { count: missing })}
        </strong>
      )}
      {findsNothing && (
        <p className="mb-2">{t('settings.infrastructure.match.confirm.withoutFilesText')}</p>
      )}
      {t('settings.infrastructure.match.confirm.text')}
    </ConfirmButton>
  );
}

/** A button whose question stays open until the change is done, since that can take a while. */
function ConfirmButton({
  label,
  title,
  confirmLabel,
  variant,
  isDisabled = false,
  focusAfter,
  change,
  children,
}: {
  label: string;
  title: string;
  confirmLabel: string;
  variant?: 'accent';
  isDisabled?: boolean;
  /** Where the focus goes when the change took the button away. */
  focusAfter?: FocusTarget;
  change: Pick<
    ReturnType<typeof useLibraryChange>,
    'mutate' | 'reset' | 'isPending' | 'isError' | 'error'
  >;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useMemo<FocusTarget>(
    () => ({
      get current() {
        return buttonRef.current ?? focusAfter?.current ?? null;
      },
    }),
    [focusAfter],
  );
  const descriptionId = useId();
  const close = () => {
    if (!change.isPending) setIsOpen(false);
  };
  return (
    <>
      <Button
        ref={buttonRef}
        variant={variant}
        aria-disabled={isDisabled}
        onClick={() => {
          if (isDisabled) return;
          change.reset();
          setIsOpen(true);
        }}
      >
        {label}
      </Button>
      {isOpen && (
        <Dialog
          role="alertdialog"
          title={title}
          aria-describedby={descriptionId}
          returnFocus={returnFocus}
          onClose={close}
        >
          <div id={descriptionId} className="text-base text-ink-soft">
            {children}
          </div>
          {change.isPending && (
            <LoadingState>{t('settings.infrastructure.match.matching')}</LoadingState>
          )}
          {change.isError && (
            <ErrorMessage className="text-[15px]">{matchErrorText(t, change.error)}</ErrorMessage>
          )}
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button aria-disabled={change.isPending} onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="accent"
              aria-disabled={change.isPending}
              onClick={() => {
                if (!change.isPending) change.mutate();
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function MatchResult({
  result: { modules },
}: {
  result: NonNullable<LibraryMatchDto['result']>;
}) {
  const { t } = useTranslation();
  const folders = useMediaFolders();
  const resume = useLibraryChange(api.startSearches);
  // Without a folder a download would have nowhere to go, so nothing looks for them.
  const hasFolder = (module: MatchedModule) =>
    folders.data === undefined || folders.data.some(({ moduleId }) => moduleId === module);
  const wanted = modules
    .filter(({ moduleId }) => hasFolder(moduleId))
    .reduce((sum, { missing }) => sum + missing.monitored, 0);
  const waiting = modules.reduce((sum, module) => sum + module.waiting, 0);
  return (
    <SettingsSection title={t('settings.infrastructure.match.result.title')}>
      <div role="status" className="space-y-1.5 rounded-lg bg-accent-surface px-5 py-4 text-[15px]">
        <p>
          {wanted === 0
            ? t('settings.infrastructure.match.result.pausedNothing')
            : t('settings.infrastructure.match.result.paused', { count: wanted })}
        </p>
        {waiting > 0 && (
          <p>{t('settings.infrastructure.match.result.waiting', { count: waiting })}</p>
        )}
      </div>
      <div className="border-b border-line">
        {modules.map((module) => (
          <ModuleRow
            key={module.moduleId}
            module={module}
            facts={[
              !hasFolder(module.moduleId) && t('settings.infrastructure.match.result.noFolder'),
            ]}
          />
        ))}
      </div>
      {resume.isError && (
        <ErrorMessage className="text-[15px]">
          {t('settings.infrastructure.match.result.resumeError')}
        </ErrorMessage>
      )}
      <div className="flex flex-wrap gap-2.5">
        <Button
          variant="accent"
          aria-disabled={resume.isPending}
          onClick={() => {
            if (!resume.isPending) resume.mutate();
          }}
        >
          {t('settings.infrastructure.match.result.resume')}
        </Button>
      </div>
    </SettingsSection>
  );
}
