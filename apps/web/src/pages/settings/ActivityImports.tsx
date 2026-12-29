// What became of finished downloads (#600): the report of the import (#32),
// which also takes a failed one again by hand (#281).
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { DownloadImportDto } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ListRow, RowList } from '../../components/ListRow';
import { ErrorMessage, ResultMessage, SuccessMessage } from '../../components/Message';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { api, ApiError } from '../../lib/api';
import { dateTimeText } from '../../lib/dates';
import { grabFailureText } from '../../lib/grab-helpers';
import { moduleLabel } from '../../lib/module-label';
import { SettingsSection } from './SettingsSection';

/** Polling stops by itself while the page is not visible. */
const POLL_MS = 10_000;
const SHOWN_AT_FIRST = 10;
const IMPORTS_KEY = ['download-imports'];

function errorCode(error: unknown): unknown {
  return error instanceof ApiError ? (error.body as { error?: unknown } | null)?.error : null;
}

/** Why an import could not even be tried again. */
function retryErrorText(t: TFunction, error: unknown): string {
  switch (errorCode(error)) {
    case 'torrent_gone':
      return t('settings.activity.imports.cannotRetry.gone');
    case 'not_completed':
      return t('settings.activity.imports.cannotRetry.unfinished');
    case 'import_running':
      return t('settings.activity.imports.cannotRetry.busy');
    case 'download_client_unavailable':
      return t('settings.activity.imports.cannotRetry.client');
    case 'root_folder_not_checked':
      return t('settings.activity.imports.cannotRetry.folder');
    case 'not_retryable':
    case 'not_found':
      return t('settings.activity.imports.cannotRetry.changed');
    default:
      return error instanceof ApiError
        ? t('errors.request', { status: error.status })
        : t('errors.unknown');
  }
}

export function ActivityImports() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const imports = useQuery({
    queryKey: IMPORTS_KEY,
    queryFn: api.downloadImports,
    // Not while the first load fails: that has a button to try again.
    refetchInterval: ({ state }) => (state.data === undefined ? false : POLL_MS),
  });
  const [showsAll, setShowsAll] = useState(false);
  const [retried, setRetried] = useState<DownloadImportDto | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const check = useMutation({ mutationFn: api.checkDownloads });

  const rows = imports.data?.imports ?? [];
  const shown = showsAll ? rows : rows.slice(0, SHOWN_AT_FIRST);

  return (
    <SettingsSection
      title={t('settings.activity.imports.title')}
      action={
        <Button
          aria-disabled={check.isPending}
          onClick={() => {
            if (check.isPending) return;
            setRetried(null);
            check.mutate();
          }}
        >
          {t('settings.activity.imports.check')}
        </Button>
      }
    >
      {/* Takes the focus when the button that had it goes away. */}
      <div ref={listRef} tabIndex={-1} className="space-y-3 outline-none">
        {check.isSuccess && retried === null && (
          <SuccessMessage className="text-[15px]">
            {t('settings.activity.imports.checking')}
          </SuccessMessage>
        )}
        {check.isError && (
          <ErrorMessage className="text-[15px]">{retryErrorText(t, check.error)}</ErrorMessage>
        )}
        {retried !== null && (
          <ResultMessage ok={retried.status === 'imported'} className="text-[15px]">
            {retried.status === 'imported'
              ? t('settings.activity.imports.retried', { name: retried.name })
              : t('settings.activity.imports.retryFailed', {
                  name: retried.name,
                })}
          </ResultMessage>
        )}
        {imports.isPending ? (
          <LoadingState>{t('settings.activity.imports.loading')}</LoadingState>
        ) : imports.isError ? (
          <ErrorState onRetry={() => void imports.refetch()} isRetrying={imports.isFetching}>
            {t('settings.activity.imports.error')}
          </ErrorState>
        ) : rows.length === 0 ? (
          <EmptyState>{t('settings.activity.imports.empty')}</EmptyState>
        ) : (
          <RowList>
            {shown.map((item) => (
              <ImportRow
                key={item.id}
                item={item}
                onRetry={() => setRetried(null)}
                onRetried={(result) => {
                  setRetried(result);
                  listRef.current?.focus();
                  void queryClient.invalidateQueries({ queryKey: IMPORTS_KEY });
                }}
              />
            ))}
          </RowList>
        )}
        {shown.length < rows.length && (
          <Button
            onClick={() => {
              setShowsAll(true);
              listRef.current?.focus();
            }}
          >
            {t('settings.activity.imports.more')}
          </Button>
        )}
      </div>
    </SettingsSection>
  );
}

function ImportRow({
  item,
  onRetry,
  onRetried,
}: {
  item: DownloadImportDto;
  onRetry: () => void;
  onRetried: (result: DownloadImportDto) => void;
}) {
  const { t, i18n } = useTranslation();
  // The outcome this row had when a long retry of it began; a new one ends that.
  const [runningSince, setRunningSince] = useState<string | null>(null);
  const isRunning = runningSince === item.createdAt;
  const retry = useMutation({
    mutationFn: (_since: string) => api.retryImport(item.id),
    onSuccess: (result, since) => {
      if ('isRunning' in result) setRunningSince(since);
      else onRetried(result);
    },
    onError: (error) => {
      // The import that is in the way is this one.
      if (errorCode(error) !== 'import_running') setRunningSince(null);
    },
  });
  const facts = [
    item.moduleId !== null && moduleLabel(t, item.moduleId),
    item.filesImported > 0 && t('settings.activity.imports.files', { count: item.filesImported }),
    dateTimeText(item.createdAt, i18n.language),
  ].filter((fact) => fact !== false);

  return (
    <ListRow
      title={item.name}
      detail={
        <>
          <p>{facts.join(', ')}</p>
          {item.reason !== null && <p>{grabFailureText(t, item.reason)}</p>}
          {isRunning ? (
            <p role="status">{t('settings.activity.imports.retryRunning')}</p>
          ) : (
            retry.isError && (
              <ErrorMessage className="text-[15px]">{retryErrorText(t, retry.error)}</ErrorMessage>
            )
          )}
        </>
      }
      status={
        item.status === 'imported'
          ? { text: t('settings.activity.imports.imported'), tone: 'good' }
          : { text: t('settings.activity.imports.failed'), tone: 'problem' }
      }
      actions={
        item.status === 'failed' && (
          <Button
            aria-disabled={retry.isPending}
            aria-label={t('settings.activity.imports.retryNamed', {
              name: item.name,
            })}
            onClick={() => {
              if (retry.isPending) return;
              onRetry();
              retry.mutate(item.createdAt);
            }}
          >
            {retry.isPending
              ? t('settings.activity.imports.retrying')
              : t('settings.activity.imports.retry')}
          </Button>
        )
      }
    />
  );
}
