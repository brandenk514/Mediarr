import type { TFunction } from 'i18next';
import type { DownloadImportReason, IndexerRelease } from '@mediarr/shared';
import { formatReleaseSize } from './media-helpers';

/** The part of a grab request that comes from the release itself. */
export function releaseGrabFields(release: IndexerRelease) {
  const { title, downloadUrl, guid, size, seeders, category } = release;
  return { title, downloadUrl, guid, size, seeders, category };
}

/** Size and seeders, for a list of facts. Usenet has no seeders, some feeds no size. */
export function releaseFacts(
  t: TFunction,
  { size, seeders }: { size: number | null; seeders: number | null },
): string[] {
  const facts = [size === null ? t('releases.unknownSize') : formatReleaseSize(size)];
  if (seeders !== null) facts.push(t('releases.seeders', { count: seeders }));
  return facts;
}

/** Why a release that was sent to a download client did not end up in the library. */
export function grabFailureText(t: TFunction, reason: DownloadImportReason): string {
  switch (reason) {
    case 'no_category':
    case 'unknown_category':
      return t('grabs.failed.category');
    case 'no_save_path':
      return t('grabs.failed.savePath');
    case 'no_files':
      return t('grabs.failed.noFiles');
    case 'no_root_folder':
      return t('grabs.failed.rootFolder');
    case 'root_folder_read_only':
      return t('grabs.failed.rootFolderReadOnly');
    case 'root_folder_unavailable':
      return t('grabs.failed.rootFolderUnavailable');
    case 'unparseable':
      return t('grabs.failed.fileNames');
    case 'target_conflict':
      return t('grabs.failed.conflict');
    case 'io_error':
      return t('grabs.failed.copy');
    case 'torrent_gone':
      return t('grabs.failed.gone');
    case 'stale':
      return t('grabs.failed.stale');
    case 'add_rejected':
      return t('grabs.failed.refused');
    case 'link_unresolved':
      return t('grabs.failed.link');
    case 'link_failed':
      return t('grabs.failed.libraryRecord');
    case 'module_not_supported':
      return t('grabs.failed.moduleNotSupported');
  }
}
