// Movies settings tab (issue #206, restyled by #598): quality profiles +
// naming over the shared managers (#37/#38 surface).
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { MOVIES_NAMING, MOVIES_QUALITY_PROFILES } from './module-config';
import { NamingManager } from './NamingManager';
import { QualityProfilesManager } from './QualityProfilesManager';
import { usePageTitle } from '../../lib/page-title';

export default function MoviesTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.movies'));
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <>
      {isAdmin ? (
        <QualityProfilesManager config={MOVIES_QUALITY_PROFILES} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}

      {isAdmin ? (
        <NamingManager config={MOVIES_NAMING} title={t('settings.tabs.movies.namingTitle')} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}
    </>
  );
}