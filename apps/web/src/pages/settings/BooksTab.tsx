// Books settings tab (issue #206, restyled by #598): quality profiles +
// naming over the shared managers (#45/#46 surface).
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { BOOKS_NAMING, BOOKS_QUALITY_PROFILES } from './module-config';
import { SharedEreaders } from './Ereaders';
import { NamingManager } from './NamingManager';
import { QualityProfilesManager } from './QualityProfilesManager';
import { usePageTitle } from '../../lib/page-title';

export default function BooksTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.books'));
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <>
      {isAdmin ? (
        <QualityProfilesManager config={BOOKS_QUALITY_PROFILES} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}

      {isAdmin ? (
        <NamingManager config={BOOKS_NAMING} title={t('settings.tabs.books.namingTitle')} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}

      {isAdmin && <SharedEreaders />}
    </>
  );
}