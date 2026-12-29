// The backups there are, the one being made, and how the last one went (#571).
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { BackupLastResultDto, BackupListItemDto } from '@mediarr/shared';
import { Button, buttonClass } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ListRow, RowList } from '../../components/ListRow';
import { ErrorMessage, ResultMessage, SuccessMessage } from '../../components/Message';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { api, ApiError } from '../../lib/api';
import { dateTimeText } from '../../lib/dates';
import { manageErrorText } from '../../lib/error-text';
import { formatReleaseSize } from '../../lib/media-helpers';
import { SettingsSection } from './SettingsSection';

/** Often while one is being made, and now and then for one that the schedule starts. */
const BUSY_POLL_MS = 2_000;
const POLL_MS = 30_000;
const SHOWN_AT_FIRST = 10;

function failureText(t: TFunction, code: string | null): string {
  switch (code) {
    case 'backup_storage_unavailable':
      return t('settings.backups.failure.storage');
    case 'disk_full':
      return t('settings.backups.failure.diskFull');
    case 'pg_dump_failed':
      return t('settings.backups.failure.dump');
    case 'pg_dump_missing':
      return t('settings.backups.failure.missing');
    case 'server_version_mismatch':
      return t('settings.backups.failure.version');
    case 'backup_in_progress':
      return t('settings.backups.failure.busy');
    default:
      return t('settings.backups.failure.other');
  }
}

function warningText(t: TFunction, code: string): string {
  return code === 'backup_dir_not_mounted'
    ? t('settings.backups.notMounted')
    : failureText(t, code);
}

function errorCode(error: unknown): unknown {
  return error instanceof ApiError ? (error.body as { error?: unknown } | null)?.error : null;
}

function errorText(t: TFunction, error: unknown): string {
  return errorCode(error) === 'backup_storage_unavailable'
    ? t('settings.backups.failure.storage')
    : manageErrorText(t, error);
}

export function BackupList() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ['backup-status'],
    queryFn: api.backupStatus,
    refetchInterval: ({ state }) =>
      state.data?.queued || state.data?.running ? BUSY_POLL_MS : POLL_MS,
  });
  const backups = useQuery({ queryKey: ['backups'], queryFn: api.backups });
  const [showsAll, setShowsAll] = useState(false);
  /** How a delete ended whose row is gone. */
  const [removal, setRemoval] = useState<{ ok: boolean; text: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const create = useMutation({
    mutationFn: api.createBackup,
    // Busy until the status tells that it was asked for.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['backup-status'] }),
  });

  const isQueued = status.data?.queued === true;
  const isRunning = status.data?.running === true;
  const isActive = isQueued || isRunning;
  const isBusy = isActive || create.isPending;

  // A backup that ended changes the list, also one that the schedule made. Its
  // result alone doesn't tell: the server may fail to store that.
  const hasStatus = status.data !== undefined;
  const lastEnd = status.data?.lastResult?.at;
  useEffect(() => {
    if (hasStatus) void queryClient.invalidateQueries({ queryKey: ['backups'] });
  }, [hasStatus, isActive, lastEnd, queryClient]);

  const warnings = status.data?.warnings ?? [];
  const lastResult = status.data?.lastResult ?? null;
  const rows = backups.data ?? [];
  const shown = showsAll ? rows : rows.slice(0, SHOWN_AT_FIRST);

  return (
    <SettingsSection
      title={t('settings.backups.title')}
      description={t('settings.backups.description')}
      action={
        <Button
          variant="accent"
          // aria-disabled, not disabled: the focus stays on the button.
          aria-disabled={isBusy}
          onClick={() => {
            if (isBusy) return;
            setRemoval(null);
            create.mutate();
          }}
        >
          {t('settings.backups.create')}
        </Button>
      }
    >
      <p className="max-w-[75ch] text-[15px] text-ink-soft">
        <strong className="font-semibold text-ink">{t('settings.backups.key.title')}</strong>{' '}
        {t('settings.backups.key.text')}
      </p>
      {/* Takes the focus when a row goes away with the button that had it. */}
      <div ref={listRef} tabIndex={-1} className="space-y-3 outline-none">
        {warnings.map((code) => (
          <ErrorState key={code}>{warningText(t, code)}</ErrorState>
        ))}
        {create.isError && (
          <ErrorMessage className="text-[15px]">{errorText(t, create.error)}</ErrorMessage>
        )}
        {status.isError && (
          <ErrorMessage className="text-[15px]">{errorText(t, status.error)}</ErrorMessage>
        )}
        {isActive ? (
          <LoadingState>
            {isRunning ? t('settings.backups.running') : t('settings.backups.queued')}
          </LoadingState>
        ) : (
          lastResult !== null && <LastResult result={lastResult} />
        )}
        {removal !== null && (
          <ResultMessage ok={removal.ok} className="text-[15px]">
            {removal.text}
          </ResultMessage>
        )}
        {backups.isPending ? (
          <LoadingState>{t('settings.backups.loading')}</LoadingState>
        ) : backups.isError ? (
          <ErrorState onRetry={() => void backups.refetch()} isRetrying={backups.isFetching}>
            {t('settings.backups.error')}
          </ErrorState>
        ) : rows.length === 0 ? (
          <EmptyState>{t('settings.backups.empty')}</EmptyState>
        ) : (
          <RowList>
            {shown.map((backup) => (
              <BackupRow
                key={backup.name}
                backup={backup}
                onAction={() => setRemoval(null)}
                onRemoved={(wasThere) => {
                  const date = dateTimeText(backup.createdAt, i18n.language);
                  setRemoval({
                    ok: wasThere,
                    text: wasThere
                      ? t('settings.backups.deleted', { date })
                      : t('settings.backups.gone', { date }),
                  });
                  listRef.current?.focus();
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
            {t('settings.backups.more', { total: rows.length - shown.length })}
          </Button>
        )}
      </div>
    </SettingsSection>
  );
}

function LastResult({ result }: { result: BackupLastResultDto }) {
  const { t, i18n } = useTranslation();
  const date = dateTimeText(result.at, i18n.language);
  if (result.ok) {
    return (
      <SuccessMessage className="text-[15px]">
        {t('settings.backups.last.ok', { date })}
      </SuccessMessage>
    );
  }
  return (
    <ErrorState>
      {result.origin === 'scheduled'
        ? t('settings.backups.last.failedScheduled', { date })
        : t('settings.backups.last.failed', { date })}{' '}
      {failureText(t, result.code)}
    </ErrorState>
  );
}

function BackupRow({
  backup,
  onAction,
  onRemoved,
}: {
  backup: BackupListItemDto;
  onAction: () => void;
  /** The row goes away; `wasThere` is false when the backup was gone already. */
  onRemoved: (wasThere: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [isAsking, setIsAsking] = useState(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const { name, versionMatch } = backup;
  const date = dateTimeText(backup.createdAt, i18n.language);
  async function takeOff(wasThere: boolean) {
    // A list that was asked for before must not bring it back.
    await queryClient.cancelQueries({ queryKey: ['backups'] });
    onRemoved(wasThere);
    queryClient.setQueriesData<BackupListItemDto[]>({ queryKey: ['backups'] }, (old) =>
      old?.filter((other) => other.name !== name),
    );
    // The canceled one may have been the first to have a new backup.
    void queryClient.invalidateQueries({ queryKey: ['backups'] });
  }
  const remove = useMutation({
    mutationFn: () => api.deleteBackup(name),
    onSuccess: () => takeOff(true),
    onError: async (error) => {
      if (errorCode(error) === 'no_such_backup') await takeOff(false);
    },
  });
  const facts = [
    formatReleaseSize(backup.sizeBytes),
    backup.mediarrVersion === null
      ? t('settings.backups.facts.noVersion')
      : t('settings.backups.facts.version', { version: backup.mediarrVersion }),
    backup.origin === 'scheduled' && t('settings.backups.facts.scheduled'),
    backup.origin === 'manual' && t('settings.backups.facts.manual'),
  ].filter((fact) => fact !== false);

  return (
    <ListRow
      title={date}
      detail={
        <>
          <p>{facts.join(', ')}</p>
          {versionMatch === 'newer' && (
            <p className="text-problem">{t('settings.backups.newer')}</p>
          )}
          {versionMatch === 'newer_compatible' && <p>{t('settings.backups.newerCompatible')}</p>}
          {versionMatch === 'older' && <p>{t('settings.backups.older')}</p>}
          {/* The restore command asks for it. */}
          <p className="font-mono text-sm">{name}</p>
          {remove.isError && (
            <ErrorMessage className="text-[15px]">{errorText(t, remove.error)}</ErrorMessage>
          )}
        </>
      }
      actions={
        <>
          <a
            href={api.backupDownloadPath(name)}
            download={name}
            aria-label={t('settings.backups.downloadNamed', { date })}
            className={buttonClass()}
          >
            {t('settings.backups.download')}
          </a>
          <Button
            ref={deleteButtonRef}
            aria-disabled={remove.isPending}
            aria-label={t('settings.backups.deleteNamed', { date })}
            onClick={() => {
              if (remove.isPending) return;
              onAction();
              remove.reset();
              setIsAsking(true);
            }}
          >
            {t('settings.backups.delete')}
          </Button>
          {isAsking && (
            <DeleteDialog
              date={date}
              returnFocus={deleteButtonRef}
              onClose={() => setIsAsking(false)}
              onConfirm={() => {
                setIsAsking(false);
                remove.mutate();
              }}
            />
          )}
        </>
      }
    />
  );
}

function DeleteDialog({
  date,
  returnFocus,
  onClose,
  onConfirm,
}: {
  date: string;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <Dialog
      role="alertdialog"
      title={t('settings.backups.confirm.title', { date })}
      aria-describedby={descriptionId}
      returnFocus={returnFocus}
      closeOnOutsideClick
      onClose={onClose}
    >
      <p id={descriptionId} className="text-base text-ink-soft">
        {t('settings.backups.confirm.text')}
      </p>
      <div className="flex flex-wrap justify-end gap-2.5">
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="destructive" onClick={onConfirm}>
          {t('settings.backups.delete')}
        </Button>
      </div>
    </Dialog>
  );
}
