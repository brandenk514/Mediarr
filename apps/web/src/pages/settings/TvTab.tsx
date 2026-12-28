// TV settings tab (issue #206, restyled by #598): quality profiles +
// episode naming over the shared managers (#109/#111/#112 surface), plus
// the TV-only series attribution opt-in (#98/#120).
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { FilenameAttributionManager } from './FilenameAttributionManager';
import { NamingManager } from './NamingManager';
import { TV_NAMING, TV_QUALITY_PROFILES } from './module-config';
import { QualityProfilesManager } from './QualityProfilesManager';
import { usePageTitle } from '../../lib/page-title';

export default function TvTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.tv'));
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <>
      {isAdmin ? (
        <QualityProfilesManager config={TV_QUALITY_PROFILES} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}

      {isAdmin ? (
        <NamingManager config={TV_NAMING} title={t('settings.tabs.tv.namingTitle')} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}

      {isAdmin ? (
        <FilenameAttributionManager />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}
    </>
  );
}