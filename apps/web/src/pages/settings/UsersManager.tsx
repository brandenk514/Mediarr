// User management (issue #16 follow-ups) — moved verbatim from the old
// monolithic Settings.tsx into the Users tab (issue #206), redesigned by
// #598: hairline rows and the create form in a dialog with an
// unsaved-changes guard.
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { CompactSelect, SelectField, TextField } from '../../components/fields';
import { useAuth } from '../../lib/auth';
import { userErrorText } from './helpers';
import { ErrorMessage } from '../../components/Message';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { useDiscardGuard } from './DiscardChanges';

export function UsersManager() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user: actingUser } = useAuth();
  const isAdmin = actingUser?.role === 'admin';
  // The tab only mounts this manager for admins; the gate keeps the
  // admin-only endpoint from being called if that ever changes.
  const users = useQuery({
    queryKey: ['users'],
    queryFn: api.users,
    enabled: isAdmin,
  });
  const [showForm, setShowForm] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const roleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: 'admin' | 'user' }) =>
      api.changeUserRole(id, { role }),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
  });

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['users'] });
    // A role change on the acting account is re-stamped server-side; refetch
    // the session so the UI can't show a stale role.
    queryClient.invalidateQueries({ queryKey: ['me'] });
  }

  return (
    <SettingsSection
      title={t('settings.users.title')}
      action={
        <Button
          ref={addButtonRef}
          // Hidden, not unmounted, while the dialog is up: the button has to
          // still exist to take the focus back on close (#392).
          hidden={showForm}
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          {t('settings.users.add')}
        </Button>
      }
    >
      {users.isError && <ErrorMessage>{userErrorText(users.error)}</ErrorMessage>}
      <div>
        {users.data?.map((user) => {
          const isSelf = user.id === actingUser?.id;
          return (
            <SettingsRow
              key={user.id}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {user.username}
                  <span className="rounded-full bg-raised px-2 py-0.5 text-xs text-ink-soft">
                    {user.role}
                  </span>
                  {isSelf && (
                    <span className="rounded-full bg-accent-surface px-2 py-0.5 text-xs text-accent-ink">
                      {t('settings.users.you')}
                    </span>
                  )}
                </span>
              }
              meta={t('settings.users.joined', {
                date: new Date(user.createdAt).toLocaleDateString(),
              })}
              actions={
                <>
                  <CompactSelect
                    label={t('settings.users.roleFor', { username: user.username })}
                    value={user.role}
                    disabled={roleMutation.isPending}
                    onChange={(event) => {
                      setActionError(null);
                      roleMutation.mutate(
                        { id: user.id, role: event.target.value as 'admin' | 'user' },
                        {
                          onSuccess: refresh,
                          onError: (error) => setActionError(userErrorText(error)),
                        },
                      );
                    }}
                  >
                    <option value="admin">admin</option>
                    <option value="user">user</option>
                  </CompactSelect>
                  <ConfirmDeleteButton
                    itemName={user.username}
                    consequence={t('settings.users.deleteConsequence')}
                    disabled={deleteMutation.isPending || isSelf}
                    title={isSelf ? t('settings.users.cannotDeleteSelf') : undefined}
                    onConfirm={() => {
                      setActionError(null);
                      deleteMutation.mutate(user.id, {
                        onSuccess: refresh,
                        onError: (error) => setActionError(userErrorText(error)),
                      });
                    }}
                  />
                </>
              }
            />
          );
        })}
      </div>

      {actionError && <ErrorMessage>{actionError}</ErrorMessage>}

      {showForm && (
        <CreateUserDialog
          onSaved={() => setShowForm(false)}
          onClose={() => setShowForm(false)}
          returnFocus={addButtonRef}
        />
      )}
    </SettingsSection>
  );
}

function CreateUserDialog({
  onSaved,
  onClose,
  returnFocus,
}: {
  onSaved: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'user'>('user');
  const [error, setError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const saveMutation = useMutation({
    mutationFn: api.createUser,
    // The refresh lives here, not on mutate(): discarding the dialog while a
    // create is in flight unmounts the form with its mutate() callbacks, and
    // the new user would not appear until a reload.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ username, password, role }, {
      onSuccess: () => {
        dirtyRef.current = false;
        onSaved();
      },
      onError: (err) => setError(userErrorText(err)),
    });
  }

  // A create in flight owns the dialog: closing mid-create would drop the
  // callbacks that report its outcome, so nothing closes until it settles.
  function requestClose() {
    if (saveMutation.isPending) {
      return;
    }
    guard.requestClose();
  }

  return (
    <>
      <Dialog title={t('settings.users.addTitle')} onClose={requestClose} returnFocus={returnFocus}>
        <form onSubmit={handleSubmit} className="space-y-4" onInput={() => { dirtyRef.current = true; }}>
          <TextField
            label={t('settings.users.usernameField')}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
            minLength={3}
            maxLength={64}
            autoComplete="off"
          />
          <SelectField
            label={t('settings.users.roleField')}
            value={role}
            onChange={(event) => setRole(event.target.value as 'admin' | 'user')}
          >
            <option value="user">user</option>
            <option value="admin">admin</option>
          </SelectField>
          <TextField
            label={t('settings.users.passwordField')}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
          />
          {error && <ErrorMessage>{error}</ErrorMessage>}
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
              {t('settings.users.create')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}