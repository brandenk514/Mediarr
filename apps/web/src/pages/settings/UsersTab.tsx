// Users tab (issue #598): user management for admins and the account
// self-service for everyone. #599 designs this section properly; #598 keeps
// both parts working inside the new layout, with the password form moved
// here from General ("Password and account are not here; see #599").
import { useTranslation } from 'react-i18next';
import { ChangePasswordForm } from './ChangePasswordForm';
import { UsersManager } from './UsersManager';
import { SettingsSection } from './SettingsSection';
import { usePageTitle } from '../../lib/page-title';

export default function UsersTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.users'));

  return (
    <>
      <UsersManager />
      <SettingsSection title={t('settings.users.account.title')}>
        <ChangePasswordForm />
      </SettingsSection>
    </>
  );
}