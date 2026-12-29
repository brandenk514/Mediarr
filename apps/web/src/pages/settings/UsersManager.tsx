// Every user, for admins (#16, designed by #599, docs/design/settings-users.webp).
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { UserDto } from '@mediarr/shared';
import { api } from '../../lib/api';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { CompactSelect, SelectField, TextField } from '../../components/fields';
import { useAuth } from '../../lib/auth';
import { userErrorText } from './helpers';
import { ErrorMessage } from '../../components/Message';
import { SettingsSection } from './SettingsSection';
import { useDiscardGuard } from './DiscardChanges';
import { PasswordDialog } from './PasswordDialog';
import { useSettingsFocus } from './settings-focus';
import { UserRow } from './UserRow';

type Role = UserDto['role'];

/** The user list, and the session: a role change can be the acting admin's own. */
function useRefreshUsers() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['users'] }),
      queryClient.invalidateQueries({ queryKey: ['me'] }),
    ]);
}

function RoleOptions() {
  const { t } = useTranslation();
  return (
    <>
      <option value="user">{t('settings.users.roles.user')}</option>
      <option value="admin">{t('settings.users.roles.admin')}</option>
    </>
  );
}

export function UsersManager() {
  const { t } = useTranslation();
  const refresh = useRefreshUsers();
  const { user: actingUser } = useAuth();
  const isAdmin = actingUser?.role === 'admin';
  // The tab only mounts this manager for admins; the gate keeps the
  // admin-only endpoint from being called if that ever changes.
  const users = useQuery({
    queryKey: ['users'],
    queryFn: api.users,
    enabled: isAdmin,
  });
  const [open, setOpen] = useState<
    { dialog: 'add' } | { dialog: 'edit' | 'password'; user: UserDto } | null
  >(null);
  const [changedId, setChangedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // `editButtonRef` is whichever of a row's buttons opened the dialog.
  const { addButtonRef, editButtonRef, returnFocus } = useSettingsFocus();

  const roleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: Role }) => api.changeUserRole(id, { role }),
  });

  function start() {
    setActionError(null);
    setChangedId(null);
  }
  const close = () => setOpen(null);

  return (
    <SettingsSection title={t('settings.users.title')}>
      {users.isError && <ErrorMessage>{userErrorText(users.error)}</ErrorMessage>}
      <ul>
        {users.data?.map((user) => (
          <UserRow
            key={user.id}
            user={user}
            isSelf={user.id === actingUser?.id}
            passwordChanged={user.id === changedId}
          >
            <CompactSelect
              label={t('settings.users.roleFor', { username: user.username })}
              value={user.role}
              disabled={roleMutation.isPending}
              onChange={(event) => {
                start();
                roleMutation.mutate(
                  { id: user.id, role: event.target.value as Role },
                  {
                    onSuccess: () => void refresh(),
                    onError: (error) => setActionError(userErrorText(error)),
                  },
                );
              }}
            >
              <RoleOptions />
            </CompactSelect>
            <Button
              aria-label={t('settings.users.password.changeFor', { username: user.username })}
              onClick={(event) => {
                start();
                editButtonRef.current = event.currentTarget;
                setOpen({ dialog: 'password', user });
              }}
            >
              {t('settings.users.password.change')}
            </Button>
            <Button
              aria-label={t('settings.users.editNamed', { username: user.username })}
              onClick={(event) => {
                start();
                editButtonRef.current = event.currentTarget;
                setOpen({ dialog: 'edit', user });
              }}
            >
              {t('settings.edit')}
            </Button>
          </UserRow>
        ))}
      </ul>

      {actionError && <ErrorMessage>{actionError}</ErrorMessage>}

      <Button
        ref={addButtonRef}
        variant="accent"
        onClick={() => {
          start();
          setOpen({ dialog: 'add' });
        }}
      >
        {t('settings.users.add')}
      </Button>

      {open?.dialog === 'add' && (
        <CreateUserDialog onSaved={close} onClose={close} returnFocus={addButtonRef} />
      )}
      {open?.dialog === 'edit' && (
        <EditUserDialog
          user={open.user}
          isSelf={open.user.id === actingUser?.id}
          onClose={close}
          onDeleted={() => {
            // Its row goes with it, so the focus goes to the Add button.
            editButtonRef.current = null;
            close();
          }}
          returnFocus={returnFocus}
        />
      )}
      {open?.dialog === 'password' && (
        <PasswordDialog
          user={open.user}
          isSelf={open.user.id === actingUser?.id}
          onSaved={() => {
            setChangedId(open.user.id);
            close();
          }}
          onClose={close}
          returnFocus={returnFocus}
        />
      )}
    </SettingsSection>
  );
}

function EditUserDialog({
  user,
  isSelf,
  onClose,
  onDeleted,
  returnFocus,
}: {
  user: UserDto;
  isSelf: boolean;
  onClose: () => void;
  onDeleted: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const refresh = useRefreshUsers();
  const [role, setRole] = useState<Role>(user.role);
  const guard = useDiscardGuard(() => role !== user.role, onClose);

  const saveMutation = useMutation({
    mutationFn: () => api.changeUserRole(user.id, { role }),
    onSuccess: () => void refresh(),
  });
  const deleteMutation = useMutation({
    mutationFn: () => api.deleteUser(user.id),
    onSuccess: () => void refresh(),
  });
  const pending = saveMutation.isPending || deleteMutation.isPending;
  const error = saveMutation.error ?? deleteMutation.error;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (role === user.role) {
      onClose();
      return;
    }
    deleteMutation.reset();
    saveMutation.mutate(undefined, { onSuccess: onClose });
  }

  function requestClose() {
    if (!pending) guard.requestClose();
  }

  return (
    <>
      <Dialog
        title={t('settings.users.editNamed', { username: user.username })}
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <SelectField
            label={t('settings.users.roleField')}
            value={role}
            onChange={(event) => setRole(event.target.value as Role)}
          >
            <RoleOptions />
          </SelectField>
          {isSelf && (
            <p className="text-base text-ink-soft">{t('settings.users.cannotDeleteSelf')}</p>
          )}
          {error && <ErrorMessage>{userErrorText(error)}</ErrorMessage>}
          <div className="flex flex-wrap justify-end gap-2.5">
            {!isSelf && (
              <span className="mr-auto">
                <ConfirmDeleteButton
                  itemName={user.username}
                  consequence={t('settings.users.deleteConsequence')}
                  disabled={pending}
                  onConfirm={() => {
                    saveMutation.reset();
                    deleteMutation.mutate(undefined, { onSuccess: onDeleted });
                  }}
                />
              </span>
            )}
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="accent" disabled={pending}>
              {t('settings.save')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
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
  const refresh = useRefreshUsers();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [error, setError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const saveMutation = useMutation({
    mutationFn: api.createUser,
    // The refresh lives here, not on mutate(): discarding the dialog while a
    // create is in flight unmounts the form with its mutate() callbacks, and
    // the new user would not appear until a reload.
    onSuccess: () => void refresh(),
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
            onChange={(event) => setRole(event.target.value as Role)}
          >
            <RoleOptions />
          </SelectField>
          <TextField
            label={t('settings.users.passwordField')}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={8}
            maxLength={1024}
            hint={t('settings.users.password.newHint')}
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