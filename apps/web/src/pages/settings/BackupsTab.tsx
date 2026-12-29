// Settings > Backups (#571): the backups with their download and delete, the
// schedule, and what to know before one is needed. Restoring is a command on
// the server on purpose (#569), so here is only the way to its steps.
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { usePageTitle } from '../../lib/page-title';
import { BackupList } from './BackupList';
import { BackupSchedule } from './BackupSchedule';
import { SettingsSection } from './SettingsSection';

export default function BackupsTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.backups'));
  const isAdmin = useAuth().user?.role === 'admin';

  if (!isAdmin) {
    return <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>;
  }
  return (
    <>
      <BackupList />
      <BackupSchedule />
      <SettingsSection title={t('settings.backups.safe.title')}>
        <div className="max-w-[75ch] space-y-3 text-[15px] text-ink-soft">
          <p>{t('settings.backups.safe.disk')}</p>
          <p>{t('settings.backups.safe.contents')}</p>
          <p>
            {t('settings.backups.safe.restore')}{' '}
            <a
              href="https://brandenk514.github.io/Mediarr/operations/backups.html#restore"
              className="text-accent-ink underline underline-offset-2"
              target="_blank"
              rel="noreferrer"
            >
              {t('settings.backups.safe.steps')}
            </a>
            .
          </p>
        </div>
      </SettingsSection>
    </>
  );
}
