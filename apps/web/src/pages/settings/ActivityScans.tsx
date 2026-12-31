// The scans that are running or waiting, and stopping them (#645). Without any,
// the group is not there.
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { LibraryScanDto } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ListRow, RowList } from '../../components/ListRow';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { ProgressBar } from '../../components/ProgressBar';
import { api } from '../../lib/api';
import {
  folderErrorText,
  isScanning,
  progressText,
  refreshMediaFolders,
  useLibraryScans,
  useMediaFolders,
} from '../../lib/library-scans';
import { watchFocus } from '../../lib/lost-focus';
import { moduleLabel } from '../../lib/module-label';
import { SettingsSection } from './SettingsSection';

export function ActivityScans() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const scans = useLibraryScans();
  const folders = useMediaFolders();
  const groupRef = useRef<HTMLDivElement>(null);
  const giveFocusBack = useRef<ReturnType<typeof watchFocus> | null>(null);
  /** The scan that was told to stop, as it was then, until it has ended. */
  const [stopping, setStopping] = useState<LibraryScanDto | null>(null);
  /** How the last one that was told to stop ended: it may have been done just before. */
  const [outcome, setOutcome] = useState<'stopped' | 'ended' | null>(null);
  const stop = useMutation({
    mutationFn: ({ rootFolderId }: LibraryScanDto) => api.stopLibraryScan(rootFolderId),
    onMutate: (scan) => {
      setStopping(scan);
      setOutcome(null);
    },
    onError: () => setStopping(null),
    onSettled: () => refreshMediaFolders(queryClient),
  });

  const all = scans.data?.scans ?? [];
  const active = all
    .filter((scan) => isScanning(scan) || scan.waiting)
    .sort((a, b) => Number(isScanning(b)) - Number(isScanning(a)));
  const pathOf = (id: string) => folders.data?.find((folder) => folder.id === id)?.path;
  const hasTwin = (scan: LibraryScanDto) =>
    all.filter(({ moduleId }) => moduleId === scan.moduleId).length > 1;
  // It ends a moment after it was told to, and only then its row goes away.
  if (
    stop.isSuccess &&
    stopping !== null &&
    !active.some(({ rootFolderId }) => rootFolderId === stopping.rootFolderId)
  ) {
    const now = all.find(({ rootFolderId }) => rootFolderId === stopping.rootFolderId);
    // One that only waited leaves no trace, unless it started in the meantime.
    const hasRun = isScanning(stopping) || now?.startedAt !== stopping.startedAt;
    setOutcome(!hasRun || now?.reason === 'stopped_by_admin' ? 'stopped' : 'ended');
    setStopping(null);
  }
  useEffect(() => {
    if (outcome !== null) void giveFocusBack.current?.(() => groupRef.current);
  }, [outcome]);
  if (active.length === 0 && stop.isIdle) return null;

  return (
    <div ref={groupRef} tabIndex={-1} className="outline-none">
      <SettingsSection title={t('settings.activity.scans.title')}>
        {stop.isError && (
          <ErrorMessage className="text-[15px]">{folderErrorText(t, stop.error)}</ErrorMessage>
        )}
        {outcome === 'stopped' && (
          <SuccessMessage className="text-[15px]">
            {t('settings.activity.scans.stopped')}
          </SuccessMessage>
        )}
        {outcome === 'ended' && (
          <p role="status" className="text-[15px] text-ink-soft">
            {t('settings.activity.scans.ended')}
          </p>
        )}
        {active.length > 0 && (
          <RowList>
            {active.map((scan) => {
              const module = moduleLabel(t, scan.moduleId);
              const path = hasTwin(scan) ? pathOf(scan.rootFolderId) : undefined;
              const { progress } = scan;
              const isStopping = stopping?.rootFolderId === scan.rootFolderId;
              return (
                <ListRow
                  key={scan.rootFolderId}
                  title={module}
                  detail={
                    <>
                      {path !== undefined && <code className="block text-sm">{path}</code>}
                      {progress?.total != null && (
                        <div className="my-2 w-104 max-w-full">
                          <ProgressBar
                            label={t('settings.activity.scans.progress', { module })}
                            // The files that are new come on top, so it never claims to be done.
                            percent={Math.min(99, (progress.checked / progress.total) * 100)}
                          />
                        </div>
                      )}
                      {isScanning(scan)
                        ? progressText(t, scan)
                        : t('settings.infrastructure.folders.last.waiting')}
                    </>
                  }
                  actions={
                    <Button
                      aria-label={t('settings.activity.scans.stopNamed', {
                        name: path ?? module,
                      })}
                      aria-disabled={stop.isPending || isStopping}
                      onClick={(event) => {
                        if (stop.isPending || isStopping) return;
                        giveFocusBack.current = watchFocus(event.currentTarget);
                        stop.mutate(scan);
                      }}
                    >
                      {isStopping
                        ? t('settings.activity.scans.stopping')
                        : t('settings.activity.scans.stop')}
                    </Button>
                  }
                />
              );
            })}
          </RowList>
        )}
      </SettingsSection>
    </div>
  );
}
