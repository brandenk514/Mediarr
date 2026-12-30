// General tab (issue #598): module visibility (#166), API tokens (M16,
// #221) and system health. Passwords live in the Users section (#599); the
// old About card's version and API address are the System health footer now. Module
// visibility is an admin's setting (#598): a normal user sees their own API
// tokens and system health, so the section is left out rather than gated
// inside.
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { ApiTokensManager } from './ApiTokensManager';
import { ConversionSettings } from './ConversionSettings';
import { ModuleVisibilityManager } from './ModuleVisibilityManager';
import { SystemHealth } from './SystemHealth';
import { usePageTitle } from '../../lib/page-title';

export default function GeneralTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.general'));
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <>
      {isAdmin && <ModuleVisibilityManager />}
      {isAdmin && <ConversionSettings />}
      <ApiTokensManager />
      <SystemHealth />
    </>
  );
}