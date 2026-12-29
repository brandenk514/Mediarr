import type { BackupDto, BackupVersionMatch } from '@mediarr/shared';

const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)/;

/** Below zero when `a` is the older release; null when one is not a release, such as 'dev'. */
function compareReleases(a: string, b: string): number | null {
  const [left, right] = [RELEASE.exec(a), RELEASE.exec(b)];
  if (left === null || right === null) return null;
  const differences = [1, 2, 3].map((part) => Number(left.at(part)) - Number(right.at(part)));
  return differences.find((difference) => difference !== 0) ?? 0;
}

/**
 * How a backup's version compares to the running one (#571). The schema comes
 * first: the restore command refuses a newer one and migrates an older one
 * (#569), whatever the releases are called.
 */
export function matchVersion(
  backup: Pick<BackupDto, 'schemaVersion' | 'mediarrVersion'>,
  current: { schemaVersion: number; mediarrVersion: string },
): BackupVersionMatch {
  if (backup.schemaVersion === null || backup.mediarrVersion === null) return 'unknown';
  const difference =
    backup.schemaVersion - current.schemaVersion ||
    (compareReleases(backup.mediarrVersion, current.mediarrVersion) ?? 0);
  if (difference === 0) return 'same';
  return difference < 0 ? 'older' : 'newer';
}
