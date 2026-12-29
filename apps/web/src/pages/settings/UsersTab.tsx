// Users tab (#599): every user for an admin, and only yourself, under the
// name Account, for everyone else.
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../lib/auth';
import { AccountSection } from './AccountSection';
import { UsersManager } from './UsersManager';
import { usePageTitle } from '../../lib/page-title';

export default function UsersTab() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  usePageTitle(isAdmin ? t('settings.pageTitles.users') : t('settings.pageTitles.account'));

  if (isAdmin) return <UsersManager />;
  return user && <AccountSection user={user} />;
}
