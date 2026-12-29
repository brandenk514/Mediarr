// What Settings > Users is for everyone but an admin (#599): only themselves.
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UserDto } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { PasswordDialog } from './PasswordDialog';
import { SettingsSection } from './SettingsSection';
import { UserRow } from './UserRow';

export function AccountSection({ user }: { user: UserDto }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  return (
    <SettingsSection title={t('settings.users.accountTitle')}>
      <ul>
        <UserRow user={user} isSelf passwordChanged={changed}>
          <Button
            ref={buttonRef}
            onClick={() => {
              setChanged(false);
              setOpen(true);
            }}
          >
            {t('settings.users.password.change')}
          </Button>
        </UserRow>
      </ul>
      {open && (
        <PasswordDialog
          user={user}
          isSelf
          onSaved={() => {
            setChanged(true);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
          returnFocus={buttonRef}
        />
      )}
    </SettingsSection>
  );
}
