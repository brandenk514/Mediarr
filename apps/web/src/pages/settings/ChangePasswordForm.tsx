// Password rotation — moved verbatim from the old monolithic Settings.tsx
// into the General tab (issue #206), relocated to the Users section by #598
// until #599 designs the section, and restyled onto the new form components.
import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Button } from '../../components/Button';
import { TextField } from '../../components/fields';
import { userErrorText } from './helpers';
import { ErrorMessage, SuccessMessage } from '../../components/Message';

export function ChangePasswordForm() {
  const { t } = useTranslation();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const saveMutation = useMutation({
    mutationFn: api.changePassword,
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaved(false);
    if (newPassword !== confirmPassword) {
      setError(t('settings.users.account.passwordMismatch'));
      return;
    }
    saveMutation.mutate(
      { currentPassword, newPassword },
      {
        onSuccess: () => {
          setSaved(true);
          setCurrentPassword('');
          setNewPassword('');
          setConfirmPassword('');
        },
        onError: (err) => setError(userErrorText(err)),
      },
    );
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-md space-y-4">
      <p className="text-sm text-ink-muted">
        {t('settings.users.account.passwordNote')}
      </p>
      <TextField
        label={t('settings.users.account.currentPassword')}
        type="password"
        value={currentPassword}
        onChange={(event) => setCurrentPassword(event.target.value)}
        required
        autoComplete="current-password"
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={t('settings.users.account.newPassword')}
          type="password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          required
          minLength={8}
          autoComplete="new-password"
        />
        <TextField
          label={t('settings.users.account.confirmPassword')}
          type="password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          required
          minLength={8}
          autoComplete="new-password"
        />
      </div>
      {error && (
        <ErrorMessage>
          {error}
        </ErrorMessage>
      )}
      {saved && (
        <SuccessMessage>
          {t('settings.users.account.changed')}
        </SuccessMessage>
      )}
      <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
        {t('settings.users.account.change')}
      </Button>
    </form>
  );
}