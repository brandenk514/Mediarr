// The media folders the server cannot use right now, at the top of
// Infrastructure like an indexer that does not answer (#645).
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { RootFolderDto } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ErrorMessage } from '../../components/Message';
import { api } from '../../lib/api';
import {
  folderErrorText,
  folderStateText,
  isOutOfReach,
  outOfReachText,
  refreshMediaFolders,
  useMediaFolders,
} from '../../lib/library-scans';

export function UnreachableFolders() {
  const folders = useMediaFolders();
  const [away, setAway] = useState<readonly string[]>([]);
  // Others that hang can keep the server from checking a folder again. That is
  // no sign that it is back.
  const shown = (folders.data ?? []).filter(
    (folder) => isOutOfReach(folder) || (folder.state === 'unknown' && away.includes(folder.id)),
  );
  if (shown.length !== away.length || shown.some(({ id }) => !away.includes(id))) {
    setAway(shown.map(({ id }) => id));
  }
  return shown.map((folder) => <UnreachableFolder key={folder.id} folder={folder} />);
}

function UnreachableFolder({ folder }: { folder: RootFolderDto }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const check = useMutation({
    mutationFn: async () => {
      const now = await api.checkRootFolder(folder.id);
      // What changed while it was away; a scan would stop if it still were.
      if (!isOutOfReach(now) && now.state !== 'unknown') await api.startLibraryScan({ rootFolderId: folder.id });
      return now;
    },
    onSettled: () => refreshMediaFolders(queryClient),
  });
  const { path } = folder;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-problem-surface px-5 py-4">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-[15px] font-semibold text-problem wrap-anywhere">
          {t('settings.infrastructure.folders.outOfReach.title', { path })}
        </p>
        <p className="text-sm text-problem/90">{outOfReachText(t, folder.moduleId)}</p>
        {check.isError ? (
          <ErrorMessage>{folderErrorText(t, check.error)}</ErrorMessage>
        ) : (
          // Only an answer to "Check again" is worth interrupting for.
          <p role={check.isSuccess ? 'alert' : undefined} className="text-sm text-problem/90">
            {folderStateText(t, folder.state)}
          </p>
        )}
      </div>
      <Button
        variant="play"
        aria-label={t('settings.infrastructure.folders.checkAgainNamed', { path })}
        aria-disabled={check.isPending}
        onClick={() => {
          if (!check.isPending) check.mutate();
        }}
      >
        {t('settings.infrastructure.folders.checkAgain')}
      </Button>
    </div>
  );
}
