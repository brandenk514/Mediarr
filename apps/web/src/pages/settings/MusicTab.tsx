// Music settings tab (issue #206, restyled by #598): quality profiles +
// naming over the shared managers (#41/#42 surface).
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { MUSIC_NAMING, MUSIC_QUALITY_PROFILES } from './module-config';
import { NamingManager } from './NamingManager';
import { QualityProfilesManager } from './QualityProfilesManager';
import { usePageTitle } from '../../lib/page-title';

export default function MusicTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.music'));
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <>
      {isAdmin ? (
        <QualityProfilesManager config={MUSIC_QUALITY_PROFILES} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}

      {isAdmin ? (
        <NamingManager config={MUSIC_NAMING} title={t('settings.tabs.music.namingTitle')} />
      ) : (
        <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>
      )}
    </>
  );
}