// General tab (issue #598): module visibility (#166), API tokens (M16,
// #221) and system health. Password and account live in the Users section
// (#598 keeps them reachable until #599 designs that section); the old About
// card's version and API address are the System health footer now.
import { useTranslation } from 'react-i18next';
import { ApiTokensManager } from './ApiTokensManager';
import { ModuleVisibilityManager } from './ModuleVisibilityManager';
import { SystemHealth } from './SystemHealth';
import { usePageTitle } from '../../lib/page-title';

export default function GeneralTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.general'));

  return (
    <>
      <ModuleVisibilityManager />
      <ApiTokensManager />
      <SystemHealth />
    </>
  );
}