// The media folders at the top of Infrastructure (#645,
// docs/design/settings-infrastructure.webp): what is in each, when it was last
// scanned, and "Scan now". In the code and the API they are root folders (#22).
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ROOT_FOLDER_MODULE, type LibraryScanDto, type RootFolderDto } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ErrorMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import {
  ADD_MEDIA_FOLDER,
  filesInFolder,
  folderErrorText,
  folderFactsText,
  folderStateText,
  isMatched,
  isOutOfReach,
  isScanning,
  lossText,
  lossToConfirm,
  refreshMediaFolders,
  useLibraryScans,
  useMediaFolders,
} from '../../lib/library-scans';
import { useLibrarySource } from '../../lib/library-source';
import { moduleLabel } from '../../lib/module-label';
import { unmatchedAddress } from '../../lib/unmatched-files';
import { MediaFolderDialog } from './MediaFolderDialog';
import { RowStatus, SettingsRow, SettingsSection } from './SettingsSection';
import { useSettingsFocus } from './settings-focus';

/** The dialog is open for a folder that is not there yet. */
const NEW = 'new';

const byModuleAndPath = (a: RootFolderDto, b: RootFolderDto) =>
  ROOT_FOLDER_MODULE.options.indexOf(a.moduleId) - ROOT_FOLDER_MODULE.options.indexOf(b.moduleId) ||
  a.path.localeCompare(b.path);

export function MediaFolders() {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  if (!isAdmin) {
    return (
      <SettingsSection title={t('settings.infrastructure.folders.title')}>
        <p className="text-sm text-ink-muted">{t('settings.infrastructure.folders.adminOnly')}</p>
      </SettingsSection>
    );
  }
  return <FolderList />;
}

function FolderList() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const folders = useMediaFolders();
  const scans = useLibraryScans();
  // Home's "Add a media folder" opens the dialog right away.
  const navigate = useNavigate();
  const isSentToAdd = useLocation().state === ADD_MEDIA_FOLDER;
  const [open, setOpen] = useState<RootFolderDto | typeof NEW | null>(isSentToAdd ? NEW : null);
  const { addButtonRef, editButtonRef, returnFocus } = useSettingsFocus();

  const scan = useMutation({
    mutationFn: (ids: string[]) =>
      Promise.all(ids.map((rootFolderId) => api.startLibraryScan({ rootFolderId }))),
    onSettled: () => refreshMediaFolders(queryClient),
  });

  const rows = [...(folders.data ?? [])].sort(byModuleAndPath);
  const scanOf = (folder: RootFolderDto) =>
    scans.data?.scans.find(({ rootFolderId }) => rootFolderId === folder.id);
  const isBusy = (folder: RootFolderDto) => {
    const now = scanOf(folder);
    return now !== undefined && (isScanning(now) || now.waiting);
  };
  const idle = rows.filter((folder) => !isBusy(folder)).map(({ id }) => id);

  function startScans(ids: string[]) {
    if (!scan.isPending && ids.length > 0) scan.mutate(ids);
  }

  function close() {
    setOpen(null);
    // Or it would open again after a reload.
    if (isSentToAdd) void navigate('.', { replace: true, state: null });
  }

  return (
    <SettingsSection
      title={t('settings.infrastructure.folders.title')}
      description={t('settings.infrastructure.folders.description')}
      action={
        <div className="flex flex-wrap gap-2">
          {rows.length > 1 && (
            <Button
              aria-disabled={scan.isPending || idle.length === 0}
              onClick={() => startScans(idle)}
            >
              {t('settings.infrastructure.folders.scanAll')}
            </Button>
          )}
          <Button
            ref={addButtonRef}
            // Hidden and not unmounted while the dialog is up: the focus comes
            // back to it, and its name is that of the button in the dialog.
            hidden={open !== null}
            onClick={() => setOpen(NEW)}
          >
            {t('settings.infrastructure.folders.add')}
          </Button>
        </div>
      }
    >
      {scan.isError && (
        <ErrorMessage className="text-[15px]">{folderErrorText(t, scan.error)}</ErrorMessage>
      )}
      {folders.data === undefined ? (
        folders.isError ? (
          <ErrorState onRetry={() => void folders.refetch()} isRetrying={folders.isFetching}>
            {t('settings.infrastructure.folders.error')}
          </ErrorState>
        ) : (
          <LoadingState>{t('settings.infrastructure.folders.loading')}</LoadingState>
        )
      ) : (
        <>
          {scans.isError && (
            <ErrorState onRetry={() => void scans.refetch()} isRetrying={scans.isFetching}>
              {t('settings.infrastructure.folders.scansError')}
            </ErrorState>
          )}
          <UnmappedModules folders={rows} />
          {rows.map((folder) => (
            <LostFiles key={folder.id} folder={folder} scan={scanOf(folder)} />
          ))}
          {rows.length === 0 && (
            <p className="text-[15px] text-ink-muted">
              {t('settings.infrastructure.folders.empty')}
            </p>
          )}
          {rows.length > 0 && (
            <div className="border-b border-line">
              {rows.map((folder) => (
                <FolderRow
                  key={folder.id}
                  folder={folder}
                  scan={scanOf(folder)}
                  actions={
                    <>
                      <Button
                        aria-label={t('settings.infrastructure.folders.scanNamed', {
                          path: folder.path,
                        })}
                        aria-disabled={scan.isPending || isBusy(folder)}
                        onClick={() => {
                          if (!isBusy(folder)) startScans([folder.id]);
                        }}
                      >
                        {t('settings.infrastructure.folders.scan')}
                      </Button>
                      <Button
                        aria-label={t('settings.editNamed', { name: folder.path })}
                        ref={
                          open !== NEW && folder.id === open?.id ? editButtonRef : undefined
                        }
                        onClick={() => setOpen(folder)}
                      >
                        {t('settings.edit')}
                      </Button>
                    </>
                  }
                />
              ))}
            </div>
          )}
        </>
      )}
      {open !== null && (
        <MediaFolderDialog
          key={open === NEW ? NEW : open.id}
          initial={open === NEW ? null : open}
          onClose={close}
          returnFocus={returnFocus}
        />
      )}
    </SettingsSection>
  );
}

function statusOf(t: TFunction, folder: RootFolderDto, scan: LibraryScanDto | undefined) {
  if (isOutOfReach(folder)) {
    return { tone: 'problem', text: t('settings.infrastructure.folders.status.outOfReach') } as const;
  }
  if (scan !== undefined && isScanning(scan)) {
    return { tone: 'muted', text: t('settings.infrastructure.folders.status.scanning') } as const;
  }
  // What the last scan found says nothing about a folder that may be gone by now.
  if (folder.state === 'unknown') {
    return { tone: 'muted', text: t('settings.infrastructure.folders.status.notChecked') } as const;
  }
  if (scan === undefined) return null;
  if (lossToConfirm(scan) !== null) {
    return {
      tone: 'attention',
      text: t('settings.infrastructure.folders.status.waitingForYou'),
    } as const;
  }
  const { moduleId } = folder;
  if (isMatched(moduleId) && scan.files.unidentified > 0) {
    return {
      tone: 'attention',
      text: t('settings.infrastructure.folders.status.unmatched', {
        count: scan.files.unidentified,
      }),
      to: unmatchedAddress(moduleId),
    } as const;
  }
  if (isMatched(moduleId) && scan.files.new > 0) {
    return {
      tone: 'muted',
      text: t('settings.infrastructure.folders.status.matching', { count: scan.files.new }),
    } as const;
  }
  return scan.status === 'completed' && !scan.waiting
    ? ({ tone: 'good', text: t('settings.infrastructure.folders.status.upToDate') } as const)
    : null;
}

function FolderRow({
  folder,
  scan,
  actions,
}: {
  folder: RootFolderDto;
  scan: LibraryScanDto | undefined;
  actions: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const status = statusOf(t, folder, scan);
  const problem = folderStateText(t, folder.state);
  return (
    <SettingsRow
      title={moduleLabel(t, folder.moduleId)}
      meta={
        <>
          <code className="block text-ink wrap-anywhere">{folder.path}</code>
          {scan !== undefined && <p className="mt-0.5">{folderFactsText(t, scan, i18n.language)}</p>}
          {problem !== null && (
            <p className={`mt-0.5 ${folder.state === 'unknown' ? '' : 'text-problem'}`}>{problem}</p>
          )}
        </>
      }
      status={
        status !== null && (
          <RowStatus tone={status.tone}>
            {status.to === undefined ? (
              status.text
            ) : (
              <Link to={status.to} className="underline underline-offset-3">
                {status.text}
              </Link>
            )}
          </RowStatus>
        )
      }
      actions={actions}
    />
  );
}

/** So many files are gone that a disk may be missing: nothing is marked before an admin says so. */
function LostFiles({ folder, scan }: { folder: RootFolderDto; scan: LibraryScanDto | undefined }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const answer = useMutation({
    mutationFn: (isGone: boolean): Promise<unknown> =>
      isGone
        ? api.confirmMissingFiles(folder.id)
        : api.startLibraryScan({ rootFolderId: folder.id }),
    onSettled: () => refreshMediaFolders(queryClient),
  });
  const missing = lossToConfirm(scan);
  if (scan === undefined || missing === null) return null;
  const { path, moduleId } = folder;
  const reply = (isGone: boolean) => {
    if (!answer.isPending) answer.mutate(isGone);
  };
  return (
    <div className="space-y-3 rounded-lg bg-accent-surface px-5 py-4">
      <div role="status">
        <p className="font-semibold wrap-anywhere">
          {lossText(t, moduleId, { missing, count: Math.max(missing, filesInFolder(scan)), path })}
        </p>
        <p className="text-[15px] text-ink-soft">
          {t('settings.infrastructure.folders.loss.explanation')}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="play"
          aria-label={t('settings.infrastructure.folders.checkAgainNamed', { path })}
          aria-disabled={answer.isPending}
          onClick={() => reply(false)}
        >
          {t('settings.infrastructure.folders.checkAgain')}
        </Button>
        <Button
          aria-label={t('settings.infrastructure.folders.loss.confirmNamed', { path })}
          aria-disabled={answer.isPending}
          onClick={() => reply(true)}
        >
          {t('settings.infrastructure.folders.loss.confirm')}
        </Button>
      </div>
      {answer.isError && (
        <ErrorMessage className="text-[15px]">{folderErrorText(t, answer.error)}</ErrorMessage>
      )}
    </div>
  );
}

/** Until #648: a media server fills these, but a download of theirs has nowhere to go. */
function UnmappedModules({ folders }: { folders: RootFolderDto[] }) {
  const { t } = useTranslation();
  const libraries = useQuery({ queryKey: ['libraries'], queryFn: api.libraries });
  const isUsed = useLibrarySource().data?.source === 'media_server';
  const unmapped = ROOT_FOLDER_MODULE.options.filter(
    (module) =>
      libraries.data?.some(({ moduleId }) => moduleId === module) &&
      !folders.some(({ moduleId }) => moduleId === module),
  );
  if (unmapped.length === 0 || !isUsed) return null;
  return (
    <p role="status" className="rounded-lg bg-accent-surface px-5 py-4 text-[15px]">
      {t('settings.infrastructure.folders.unmapped', {
        modules: unmapped.map((module) => moduleLabel(t, module)).join(', '),
      })}
    </p>
  );
}
