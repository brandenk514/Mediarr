// Settings > Activity (issue #600, docs/design/settings-activity.webp): what
// Mediarr and its download clients are doing. One component per group, so that
// podcast downloads (#460) and subtitles (#475) can join.
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { usePageTitle } from '../../lib/page-title';
import { ActivityDownloads } from './ActivityDownloads';
import { ActivityImports } from './ActivityImports';
import { ActivityJobs } from './ActivityJobs';
import { ActivityScans } from './ActivityScans';

export default function ActivityTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.activity'));
  const isAdmin = useAuth().user?.role === 'admin';

  if (!isAdmin) {
    return <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>;
  }
  return (
    <>
      <ActivityScans />
      <ActivityDownloads />
      <ActivityImports />
      <ActivityJobs />
    </>
  );
}
