// What is in the download clients right now (#600). Every client is asked by
// itself, so one that doesn't answer leaves the others' downloads in the list.
import { useId, useRef, useState, type RefObject } from 'react';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { ClientDownloadDto, DownloadClientDto, TorrentStatus } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ListRow, RowList } from '../../components/ListRow';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { api, ApiError } from '../../lib/api';
import { moduleLabel } from '../../lib/module-label';
import { SettingsSection } from './SettingsSection';

/** Polling stops by itself while the page is not visible. */
const POLL_MS = 5_000;

/** A client can seed hundreds of torrents; the busy ones come first. */
const SHOWN_AT_FIRST = 20;

/** What a client holds as far as known, and why it didn't answer the last time. */
interface ClientAnswer {
  downloads: ClientDownloadDto[];
  error: unknown;
}

const downloadsOf = (clientId: string) => ({ queryKey: ['downloads', clientId] });

// A client that is down is an answer too. As a failed query it would go back
// to "loading" at every poll, and be asked again and again in between. What it
// held before stays in the list, or one slow answer would close an open question.
const askClient = (queryClient: QueryClient, clientId: string): Promise<ClientAnswer> =>
  api.downloads(clientId).then(
    (downloads) => ({ downloads, error: null }),
    (error: unknown) => ({
      downloads:
        queryClient.getQueryData<ClientAnswer>(downloadsOf(clientId).queryKey)?.downloads ?? [],
      error,
    }),
  );

function errorCode(error: unknown): unknown {
  return error instanceof ApiError ? (error.body as { error?: unknown } | null)?.error : undefined;
}

/**
 * Whether only a change in the settings can help. Asking such a client again
 * and again does harm: every time is a failed sign-in, and qBittorrent shuts
 * Mediarr out for an hour after five of them.
 */
function needsSetup(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'unauthorized' || code === 'credential_key_required';
}

const STATUS_ORDER: TorrentStatus[] = [
  'error',
  'downloading',
  'verifying',
  'queued',
  'paused',
  'seeding',
];

interface Download extends ClientDownloadDto {
  client: DownloadClientDto;
}

/** Why a client could not be asked, or did not do what it was asked. */
function clientErrorText(t: TFunction, error: unknown, client: string): string {
  if (!(error instanceof ApiError)) return t('errors.unknown');
  switch (errorCode(error)) {
    case 'unauthorized':
      return t('settings.activity.downloads.failed.unauthorized', { client });
    case 'credential_key_required':
      return t('settings.activity.downloads.failed.credentialKey', { client });
    case 'unreachable':
    case 'timeout':
      return t('settings.activity.downloads.failed.notAnswering', { client });
    default:
      return t('settings.activity.downloads.failed.other', { client });
  }
}

function statusOf(t: TFunction, status: TorrentStatus) {
  switch (status) {
    case 'paused':
      return { text: t('settings.activity.downloads.status.paused') };
    case 'queued':
      return { text: t('settings.activity.downloads.status.queued') };
    case 'verifying':
      return { text: t('settings.activity.downloads.status.verifying') };
    case 'downloading':
      return { text: t('settings.activity.downloads.status.downloading') };
    case 'seeding':
      return {
        text: t('settings.activity.downloads.status.seeding'),
        tone: 'good' as const,
      };
    case 'error':
      return {
        text: t('settings.activity.downloads.status.error'),
        tone: 'problem' as const,
      };
  }
}

/** "Transmission, 88% done, ratio 0.1, for Movies". */
function factsOf(t: TFunction, { client, progress, ratio, moduleId, startedByMediarr }: Download) {
  return [
    client.name,
    progress >= 1
      ? t('settings.activity.downloads.finished')
      : // Down, so that only a finished one says 100%.
        t('settings.activity.downloads.done', {
          percent: Math.floor(progress * 100),
        }),
    ratio !== undefined && t('settings.activity.downloads.ratio', { ratio: ratio.toFixed(1) }),
    moduleId !== null &&
      t('settings.activity.downloads.for', {
        module: moduleLabel(t, moduleId),
      }),
    !startedByMediarr && t('settings.activity.downloads.notOurs'),
  ]
    .filter((fact) => fact !== false)
    .join(', ');
}

const rowKey = ({ client, id }: Download) => `${client.id} ${id}`;

export function ActivityDownloads() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const clients = useQuery({
    queryKey: ['download-clients'],
    queryFn: api.downloadClients,
  });
  const lists = useQueries({
    queries: (clients.data ?? []).map((client) => ({
      ...downloadsOf(client.id),
      queryFn: () => askClient(queryClient, client.id),
      refetchInterval: ({ state }: { state: { data?: ClientAnswer } }) =>
        needsSetup(state.data?.error) ? (false as const) : POLL_MS,
    })),
  });
  const [showsAll, setShowsAll] = useState(false);
  // A paused download goes down the list; its row must not leave with the button just pressed.
  const [used, setUsed] = useState<ReadonlySet<string>>(new Set());
  const [removed, setRemoved] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const asked = (clients.data ?? []).flatMap((client, index) => {
    const list = lists.at(index);
    return list ? [{ client, list }] : [];
  });
  const downloads: Download[] = asked
    .flatMap(({ client, list }) =>
      (list.data?.downloads ?? []).map((download) => ({ ...download, client })),
    )
    .sort(
      (a, b) =>
        STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
        (b.addedAt ?? '').localeCompare(a.addedAt ?? '') ||
        a.name.localeCompare(b.name),
    );
  const shown = downloads.filter(
    (download, index) => showsAll || index < SHOWN_AT_FIRST || used.has(rowKey(download)),
  );
  const isLoading = clients.isPending || asked.some(({ list }) => list.isPending);

  return (
    <SettingsSection
      title={t('settings.activity.downloads.title')}
      description={t('settings.activity.downloads.description')}
    >
      {/* Takes the focus when a row goes away with the button that had it. */}
      <div ref={listRef} tabIndex={-1} className="space-y-3 outline-none">
        {removed !== null && <SuccessMessage className="text-[15px]">{removed}</SuccessMessage>}
        {clients.isError && (
          <ErrorState onRetry={() => void clients.refetch()} isRetrying={clients.isFetching}>
            {t('settings.activity.downloads.error')}
          </ErrorState>
        )}
        {clients.data?.length === 0 && (
          <EmptyState>{t('settings.activity.downloads.noClients')}</EmptyState>
        )}
        {asked.map(
          ({ client, list }) =>
            list.data?.error != null && (
              <ErrorState
                key={client.id}
                onRetry={needsSetup(list.data.error) ? () => void list.refetch() : undefined}
                isRetrying={list.isFetching}
              >
                {clientErrorText(t, list.data.error, client.name)}
              </ErrorState>
            ),
        )}
        {shown.length > 0 && (
          <RowList>
            {shown.map((download) => (
              <DownloadRow
                key={rowKey(download)}
                download={download}
                onAction={() => {
                  setRemoved(null);
                  setUsed((old) => new Set(old).add(rowKey(download)));
                }}
                onRemoved={() => {
                  setRemoved(
                    t('settings.activity.downloads.removed', {
                      name: download.name,
                      client: download.client.name,
                    }),
                  );
                  listRef.current?.focus();
                }}
              />
            ))}
          </RowList>
        )}
        {asked.map(
          ({ client, list }) =>
            list.data?.error === null &&
            list.data.downloads.length === 0 && (
              <p key={client.id} className="text-[15px] text-ink-muted">
                {t('settings.activity.downloads.empty', {
                  client: client.name,
                })}
              </p>
            ),
        )}
        {isLoading && <LoadingState>{t('settings.activity.downloads.loading')}</LoadingState>}
        {shown.length < downloads.length && (
          <Button
            onClick={() => {
              setShowsAll(true);
              listRef.current?.focus();
            }}
          >
            {t('settings.activity.downloads.more', {
              total: downloads.length - shown.length,
            })}
          </Button>
        )}
      </div>
    </SettingsSection>
  );
}

function DownloadRow({
  download,
  onAction,
  onRemoved,
}: {
  download: Download;
  onAction: () => void;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { client, id, name, status, isStopped } = download;
  const [isAsking, setIsAsking] = useState(false);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const reload = () => queryClient.invalidateQueries(downloadsOf(client.id));

  // An error can stop a download too, and then only resuming gets it going again.
  const isPaused = status === 'paused' || isStopped === true;
  const toggle = useMutation({
    mutationFn: () => (isPaused ? api.resumeDownload : api.pauseDownload)(client.id, id),
    // Busy until the list is loaded again, or the button would do the same once more.
    onSettled: reload,
  });
  const remove = useMutation({
    mutationFn: () => api.removeDownload(client.id, id),
    onSuccess: async () => {
      // Not left to the next poll, and a poll that was sent before must not bring it back.
      await queryClient.cancelQueries(downloadsOf(client.id));
      onRemoved();
      queryClient.setQueriesData<ClientAnswer>(
        downloadsOf(client.id),
        (old) => old && { ...old, downloads: old.downloads.filter((other) => other.id !== id) },
      );
    },
  });
  const failure = toggle.error ?? remove.error;

  return (
    <ListRow
      title={name}
      detail={
        <>
          <p>{factsOf(t, download)}</p>
          {failure !== null && (
            <ErrorMessage className="text-[15px]">
              {t('settings.activity.downloads.actionFailed', {
                reason: clientErrorText(t, failure, client.name),
              })}
            </ErrorMessage>
          )}
        </>
      }
      status={statusOf(t, status)}
      actions={
        <>
          <Button
            // aria-disabled, not disabled: the focus stays on the button.
            aria-disabled={toggle.isPending}
            aria-label={
              isPaused
                ? t('settings.activity.downloads.resumeNamed', { name })
                : t('settings.activity.downloads.pauseNamed', { name })
            }
            className="min-w-22"
            onClick={() => {
              if (toggle.isPending) return;
              onAction();
              remove.reset();
              toggle.mutate();
            }}
          >
            {isPaused
              ? t('settings.activity.downloads.resume')
              : t('settings.activity.downloads.pause')}
          </Button>
          <Button
            ref={removeButtonRef}
            aria-disabled={remove.isPending}
            aria-label={t('settings.activity.downloads.removeNamed', { name })}
            onClick={() => {
              if (remove.isPending) return;
              onAction();
              toggle.reset();
              remove.reset();
              setIsAsking(true);
            }}
          >
            {t('settings.activity.downloads.remove')}
          </Button>
          {isAsking && (
            <RemoveDialog
              download={download}
              returnFocus={removeButtonRef}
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

function RemoveDialog({
  download: { client, name, progress, moduleId, startedByMediarr, isImported },
  returnFocus,
  onClose,
  onConfirm,
}: {
  download: Download;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  // Also one that Mediarr didn't start: the import takes everything in its categories.
  const awaitsImport = progress >= 1 && !isImported && (startedByMediarr || moduleId !== null);
  return (
    <Dialog
      role="alertdialog"
      title={t('settings.activity.downloads.confirm.title', { name })}
      aria-describedby={descriptionId}
      returnFocus={returnFocus}
      closeOnOutsideClick
      onClose={onClose}
    >
      <div id={descriptionId} className="space-y-3 text-base text-ink-soft">
        {!startedByMediarr && <p>{t('settings.activity.downloads.confirm.notOurs')}</p>}
        <p>
          {t('settings.activity.downloads.confirm.files', {
            client: client.name,
          })}
        </p>
        {startedByMediarr && progress < 1 && (
          <p>{t('settings.activity.downloads.confirm.unfinished')}</p>
        )}
        {awaitsImport && <p>{t('settings.activity.downloads.confirm.notImported')}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2.5">
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="destructive" onClick={onConfirm}>
          {t('settings.activity.downloads.remove')}
        </Button>
      </div>
    </Dialog>
  );
}
