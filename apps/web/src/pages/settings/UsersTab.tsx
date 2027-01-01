// Users tab (#599): every user for an admin, and only yourself, under the
// name Account, for everyone else. Below it, what is for oneself (#522).
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { OwnEreaders } from './Ereaders';
import { AccountSection } from './AccountSection';
import { DiscoverPreferencesSection } from './DiscoverPreferencesSection';
import { UsersManager } from './UsersManager';
import { usePageTitle } from '../../lib/page-title';

export default function UsersTab() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  usePageTitle(isAdmin ? t('settings.pageTitles.users') : t('settings.pageTitles.account'));

  if (!user) return null;
  return (
    <>
      {isAdmin ? <UsersManager /> : <AccountSection user={user} />}
      <OwnEreaders />
      <DiscoverPreferencesSection />
    </>
  );
}
