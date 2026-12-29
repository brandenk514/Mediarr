// Changing a password (#599, docs/design/settings-password.webp): your own,
// or, for an admin, someone else's. Both ask for the password of whoever is
// signed in, so an open session is not enough to take over an account.
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { UserDto } from '@mediarr/shared';
import { api, ApiError } from '../../lib/api';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { TextField } from '../../components/fields';
import { ErrorMessage } from '../../components/Message';
import { useDiscardGuard } from './DiscardChanges';
import { userErrorText } from './helpers';

function isWrongPassword(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.body as { error?: unknown } | null)?.error === 'invalid_credentials'
  );
}

function saveErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return error.retryAfterSeconds === undefined
      ? t('settings.users.password.paused')
      : t('settings.users.password.pausedMinutes', {
          count: Math.ceil(error.retryAfterSeconds / 60),
        });
  }
  return userErrorText(error);
}

export function PasswordDialog({
  user,
  isSelf,
  onSaved,
  onClose,
  returnFocus,
}: {
  user: UserDto;
  isSelf: boolean;
  onSaved: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const [ownPassword, setOwnPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const ownRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const saveMutation = useMutation({
    mutationFn: () =>
      isSelf
        ? api.changePassword({ currentPassword: ownPassword, newPassword })
        : api.setUserPassword(user.id, { adminPassword: ownPassword, newPassword }),
  });
  const wrongPassword = isWrongPassword(saveMutation.error);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A second Enter while the first is on its way.
    if (saveMutation.isPending) return;
    saveMutation.reset();
    if (newPassword !== confirmPassword) {
      setMismatch(true);
      confirmRef.current?.focus();
      return;
    }
    saveMutation.mutate(undefined, {
      onSuccess: () => {
        dirtyRef.current = false;
        onSaved();
      },
      onError: (error) => {
        if (isWrongPassword(error)) ownRef.current?.focus();
      },
    });
  }

  // Closing mid-save would drop the answer to whether it worked.
  function requestClose() {
    if (saveMutation.isPending) return;
    guard.requestClose();
  }

  return (
    <>
      <Dialog
        title={
          isSelf
            ? t('settings.users.password.ownTitle')
            : t('settings.users.password.otherTitle', { username: user.username })
        }
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form
          onSubmit={handleSubmit}
          className="space-y-4"
          onInput={() => {
            dirtyRef.current = true;
          }}
        >
          {/* Tells password managers whose new password this is. Without it they
              take the admin's own login for the one that changed. */}
          <input
            type="text"
            autoComplete="username"
            value={user.username}
            readOnly
            hidden
            tabIndex={-1}
            aria-hidden="true"
          />
          <TextField
            ref={ownRef}
            label={
              isSelf ? t('settings.users.password.current') : t('settings.users.password.yours')
            }
            hint={isSelf ? undefined : t('settings.users.password.yoursHint')}
            error={
              !wrongPassword
                ? undefined
                : isSelf
                  ? t('settings.users.password.wrongCurrent')
                  : t('settings.users.password.wrongYours')
            }
            type="password"
            value={ownPassword}
            onChange={(event) => setOwnPassword(event.target.value)}
            required
            maxLength={1024}
            // The admin's own is not the old password of the account above.
            autoComplete={isSelf ? 'current-password' : 'off'}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t('settings.users.password.new')}
              hint={t('settings.users.password.newHint')}
              type="password"
              value={newPassword}
              onChange={(event) => {
                setNewPassword(event.target.value);
                setMismatch(false);
              }}
              required
              minLength={8}
              maxLength={1024}
              autoComplete="new-password"
            />
            <TextField
              ref={confirmRef}
              label={t('settings.users.password.confirm')}
              error={mismatch ? t('settings.users.password.mismatch') : undefined}
              type="password"
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                setMismatch(false);
              }}
              required
              maxLength={1024}
              autoComplete="new-password"
            />
          </div>
          <p className="text-base text-ink-soft">
            {isSelf
              ? t('settings.users.password.ownNote')
              : t('settings.users.password.otherNote', { username: user.username })}
          </p>
          {saveMutation.isError && !wrongPassword && (
            <ErrorMessage>{saveErrorText(t, saveMutation.error)}</ErrorMessage>
          )}
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
              {t('settings.users.password.change')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}
