import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ROOT_FOLDER_MODULE } from '@mediarr/shared';
import type {
  MediaLibraryDto,
  MediaServerDto,
  MediaServerHealth,
  MediaServerRequest,
  MediaServerTestResult,
  MediaServerType,
  RootFolderDto,
  RootFolderModule,
  RootFolderRequest,
} from '@mediarr/shared';

const TYPE_LABEL: Record<MediaServerType, string> = { plex: 'Plex', jellyfin: 'Jellyfin' };

export function apiErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'credential_required':
        return 'A credential is required: a Plex token, or a Jellyfin API key (or username + password).';
      case 'invalid_credentials':
        return 'The media server rejected those credentials.';
      case 'credential_key_required':
        return 'Mediarr has no CREDENTIAL_KEY configured, so credentials cannot be stored.';
      case 'credential_exchange_failed':
        return 'Could not reach the media server to complete sign-in.';
      case 'invalid_request':
        return 'Check the name and URL — the URL must be a plain http(s) address.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

function probeMessageText(message: string | undefined): string {
  switch (message) {
    case 'unauthorized':
    case 'invalid_credentials':
      return 'Rejected: the token or credentials are not valid.';
    case 'unreachable':
      return 'Could not reach the server.';
    case 'timeout':
      return 'The server did not respond in time.';
    case 'unexpected_response':
      return 'The server returned an unexpected response.';
    default:
      return message?.startsWith('unexpected_status_')
        ? `The server returned HTTP ${message.replace('unexpected_status_', '')}.`
        : 'Connection failed.';
  }
}

/** Static sync reason codes that probeMessageText does not already cover. */
export function syncErrorText(code: string | null): string {
  switch (code) {
    case 'credential_required':
      return 'The media server has no stored credential.';
    case 'credential_key_required':
      return 'Mediarr has no CREDENTIAL_KEY configured, so credentials cannot be read.';
    case 'malformed_payload':
      return 'The media server returned an unexpected payload.';
    case 'not_found':
      return 'The library or its media server no longer exists.';
    case 'internal_error':
      return 'Internal error — check the server logs.';
    default:
      return probeMessageText(code ?? undefined);
  }
}

const MODULE_LABEL: Record<string, string> = {
  tv: 'TV',
  movies: 'Movies',
  music: 'Music',
  books: 'Books',
  games: 'Games',
};

/** Maps the static user/password API codes to user-facing text. */
export function userErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_credentials':
        return 'Your current password is incorrect.';
      case 'username_conflict':
        return 'That username is already taken.';
      case 'last_admin':
        return 'This is the last admin account — make another user an admin first.';
      case 'cannot_delete_self':
        return 'You cannot delete your own account.';
      case 'invalid_request':
        return 'Check the inputs — usernames are 3-64 characters, passwords at least 8.';
      case 'not_found':
        return 'That user no longer exists.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the static root-folder API codes to user-facing text. */
export function rootFolderErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_path':
        return 'The path must be absolute and free of "." and ".." segments — e.g. /media/tv.';
      case 'path_conflict':
        return 'Another root folder already uses that exact path.';
      case 'path_overlap':
        return 'That path overlaps an existing root folder — root folders must not contain each other.';
      case 'invalid_request':
        return 'Check the module and path.';
      case 'not_found':
        return 'That root folder no longer exists.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

export function testResultText(result: MediaServerTestResult): string {
  if (result.ok) {
    const detail = [result.serverName, result.version].filter((part) => part !== undefined).join(' · ');
    return detail.length > 0 ? `Connected — ${detail}` : 'Connected';
  }
  return probeMessageText(result.message);
}

export function healthText(health: MediaServerHealth): string {
  if (!health.ok) {
    return `Unhealthy — ${probeMessageText(health.message)}`;
  }
  const detail = [health.serverName, health.version].filter((part) => part !== undefined).join(' · ');
  const when = new Date(health.checkedAt).toLocaleString();
  return detail.length > 0
    ? `Healthy — ${detail} · checked ${when}`
    : `Healthy · checked ${when}`;
}

const inputClass =
  'w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500';
const labelClass = 'mb-1 block text-sm font-medium text-zinc-300';
const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50';

export default function Settings() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
        <p className="text-sm text-zinc-400">Server connections and application info</p>
      </header>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Account</h2>
        <ChangePasswordForm />
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Media servers</h2>
        {isAdmin ? (
          <MediaServersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage media servers.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Libraries</h2>
        {isAdmin ? (
          <LibrariesManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can view libraries.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Root folders</h2>
        {isAdmin ? (
          <RootFoldersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage root folders.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Users</h2>
        {isAdmin ? (
          <UsersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage users.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Download clients</h2>
        <p className="text-sm text-zinc-400">
          Transmission and qBittorrent integrations arrive with milestone M4.
        </p>
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">About</h2>
        <dl className="space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="text-zinc-500">Version:</dt>
            <dd className="text-zinc-200">{health.data?.version ?? '—'}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-zinc-500">API:</dt>
            <dd className="text-zinc-200">/api/v1</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

function MediaServersManager() {
  const queryClient = useQueryClient();
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<MediaServerDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const unhealthy = (servers.data ?? []).filter(
    (server) => server.health !== null && !server.health.ok,
  );

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteMediaServer(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testMediaServer(id),
  });
  const syncLibrariesMutation = useMutation({
    mutationFn: (id: string) => api.triggerMediaServerSync(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      {servers.isError && (
        <p className="text-sm text-red-400">{apiErrorText(servers.error)}</p>
      )}

      {servers.data?.length === 0 && !showForm && (
        <p className="text-sm text-zinc-400">
          No media servers connected yet. Add a Plex or Jellyfin server to start syncing
          libraries.
        </p>
      )}

      {unhealthy.length > 0 && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {unhealthy.length === 1
            ? `${unhealthy[0]?.name} is unhealthy.`
            : `${unhealthy.length} media servers are unhealthy.`}{' '}
          Results below are from the last health check — run Test to re-check now.
        </div>
      )}

      <ul className="space-y-2">
        {servers.data?.map((server) => {
          return (
            <li
              key={server.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{server.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {TYPE_LABEL[server.type]}
                  </span>
                </div>
                <p className="truncate text-xs text-zinc-500">{server.url}</p>
                {server.health ? (
                  <p
                    className={`text-xs ${server.health.ok ? 'text-emerald-400' : 'text-red-400'}`}
                  >
                    {healthText(server.health)}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-500">Not checked yet</p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={syncLibrariesMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    syncLibrariesMutation.mutate(server.id, {
                      // Discovery runs as a background job; the Libraries
                      // section polls and picks the new rows up on its next
                      // refetch.
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['libraries'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
                    });
                  }}
                >
                  Sync libraries
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={testMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    testMutation.mutate(server.id, {
                      // The test result is persisted server-side; refetch so
                      // the health line is the single source of truth.
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['media-servers'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
                    });
                  }}
                >
                  Test
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(server);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                  disabled={deleteMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    deleteMutation.mutate(server.id, {
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['media-servers'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <ServerForm
          initial={editing}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add media server
        </button>
      )}
    </div>
  );
}

function LibrariesManager() {
  const queryClient = useQueryClient();
  // Sync jobs run asynchronously; polling keeps rows and statuses live —
  // faster while anything is mid-flight, slower when idle. Polling pauses
  // when the tab is hidden (react-query default).
  const libraries = useQuery({
    queryKey: ['libraries'],
    queryFn: api.libraries,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((library) => library.syncState === 'syncing') ? 2_000 : 5_000,
  });
  // Shares the media-servers cache with MediaServersManager, so this is free
  // and only used to label which server a library lives on.
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const [actionError, setActionError] = useState<string | null>(null);

  const serverNameById = new Map((servers.data ?? []).map((server) => [server.id, server.name]));

  const syncMutation = useMutation({
    mutationFn: (id: string) => api.triggerLibrarySync(id),
  });

  function syncStatus(library: MediaLibraryDto): { text: string; className: string } {
    if (library.syncState === 'syncing') {
      return { text: 'Syncing…', className: 'animate-pulse text-indigo-400' };
    }
    if (library.syncState === 'error') {
      return { text: `Failed — ${syncErrorText(library.lastError)}`, className: 'text-red-400' };
    }
    if (library.lastSyncAt === null) {
      return { text: 'Never synced', className: 'text-zinc-500' };
    }
    return {
      text: `Synced · ${new Date(library.lastSyncAt).toLocaleString()}`,
      className: 'text-emerald-400',
    };
  }

  return (
    <div className="space-y-4">
      {libraries.isError && (
        <p className="text-sm text-red-400">{apiErrorText(libraries.error)}</p>
      )}

      {libraries.data?.length === 0 && (
        <p className="text-sm text-zinc-400">
          No libraries yet. Connect a media server above and press Sync libraries to discover
          them.
        </p>
      )}

      <ul className="space-y-2">
        {libraries.data?.map((library) => {
          const status = syncStatus(library);
          const serverName = serverNameById.get(library.mediaServerId);
          return (
            <li
              key={library.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{library.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {library.contentType}
                  </span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {library.moduleId === null
                      ? 'No module'
                      : (MODULE_LABEL[library.moduleId] ?? library.moduleId)}
                  </span>
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {library.itemCount} items
                  {serverName === undefined ? '' : ` · on ${serverName}`}
                </p>
                <p className={`text-xs ${status.className}`}>{status.text}</p>
              </div>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={
                  library.syncState === 'syncing' ||
                  (syncMutation.isPending && syncMutation.variables === library.id)
                }
                onClick={() => {
                  setActionError(null);
                  syncMutation.mutate(library.id, {
                    // The trigger only queues the job; refetch so the row shows
                    // the syncing state and the poll picks up the outcome.
                    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['libraries'] }),
                    onError: (error) => setActionError(apiErrorText(error)),
                  });
                }}
              >
                Sync now
              </button>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}
    </div>
  );
}

function ChangePasswordForm() {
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
      setError('The new passwords do not match.');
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
    <form onSubmit={handleSubmit} className="max-w-md space-y-3">
      <p className="text-sm text-zinc-400">
        Rotating your password signs out every other device — you stay signed in here.
      </p>
      <div>
        <label htmlFor="current-password" className={labelClass}>
          Current password
        </label>
        <input
          id="current-password"
          type="password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          required
          autoComplete="current-password"
          className={inputClass}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="new-password" className={labelClass}>
            New password
          </label>
          <input
            id="new-password"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="confirm-password" className={labelClass}>
            Confirm new password
          </label>
          <input
            id="confirm-password"
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
            className={inputClass}
          />
        </div>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      {saved && (
        <p className="text-sm text-emerald-400">
          Password changed — other devices have been signed out.
        </p>
      )}
      <button
        type="submit"
        disabled={saveMutation.isPending}
        className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
      >
        Change password
      </button>
    </form>
  );
}

function UsersManager() {
  const queryClient = useQueryClient();
  const { user: actingUser } = useAuth();
  const users = useQuery({ queryKey: ['users'], queryFn: api.users });
  const [showForm, setShowForm] = useState(false);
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
    <div className="space-y-4">
      {users.isError && <p className="text-sm text-red-400">{userErrorText(users.error)}</p>}

      <ul className="space-y-2">
        {users.data?.map((user) => {
          const isSelf = user.id === actingUser?.id;
          return (
            <li
              key={user.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{user.username}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {user.role}
                  </span>
                  {isSelf && (
                    <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                      you
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500">
                  Joined {new Date(user.createdAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label={`Role for ${user.username}`}
                  value={user.role}
                  disabled={roleMutation.isPending}
                  className={secondaryButtonClass}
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
                </select>
                <button
                  type="button"
                  className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                  disabled={deleteMutation.isPending || isSelf}
                  title={isSelf ? 'You cannot delete your own account.' : undefined}
                  onClick={() => {
                    setActionError(null);
                    deleteMutation.mutate(user.id, {
                      onSuccess: refresh,
                      onError: (error) => setActionError(userErrorText(error)),
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm ? (
        <CreateUserForm
          onSaved={() => {
            refresh();
            setShowForm(false);
          }}
          onCancel={() => setShowForm(false)}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add user
        </button>
      )}
    </div>
  );
}

function CreateUserForm({
  onSaved,
  onCancel,
}: {
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'user'>('user');
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: api.createUser,
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ username, password, role }, {
      onSuccess: onSaved,
      onError: (err) => setError(userErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">Add user</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="new-username" className={labelClass}>
            Username
          </label>
          <input
            id="new-username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
            minLength={3}
            maxLength={64}
            autoComplete="off"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="new-user-role" className={labelClass}>
            Role
          </label>
          <select
            id="new-user-role"
            value={role}
            onChange={(event) => setRole(event.target.value as 'admin' | 'user')}
            className={inputClass}
          >
            <option value="user">user</option>
            <option value="admin">admin</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="new-user-password" className={labelClass}>
          Password
        </label>
        <input
          id="new-user-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          minLength={8}
          autoComplete="new-password"
          className={inputClass}
        />
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Create user
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RootFoldersManager() {
  const queryClient = useQueryClient();
  const rootFolders = useQuery({ queryKey: ['root-folders'], queryFn: api.rootFolders });
  // Shares the libraries cache with LibrariesManager; only used to surface
  // modules that have synced libraries but no root folder yet.
  const libraries = useQuery({ queryKey: ['libraries'], queryFn: api.libraries });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<RootFolderDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteRootFolder(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  const libraryCountByModule = new Map<string, number>();
  for (const library of libraries.data ?? []) {
    if (library.moduleId !== null) {
      libraryCountByModule.set(
        library.moduleId,
        (libraryCountByModule.get(library.moduleId) ?? 0) + 1,
      );
    }
  }

  const folders = rootFolders.data ?? [];
  const unmappedModules = ROOT_FOLDER_MODULE.options.filter(
    (moduleId) =>
      (libraryCountByModule.get(moduleId) ?? 0) > 0 &&
      !folders.some((folder) => folder.moduleId === moduleId),
  );

  return (
    <div className="space-y-4">
      {rootFolders.isError && (
        <p className="text-sm text-red-400">{rootFolderErrorText(rootFolders.error)}</p>
      )}

      {unmappedModules.length > 0 && (
        <div className="rounded-lg border border-amber-900 bg-amber-950/40 px-4 py-3 text-sm text-amber-300">
          {unmappedModules.length === 1
            ? `${MODULE_LABEL[unmappedModules[0] ?? ''] ?? unmappedModules[0]} has synced libraries but no root folder.`
            : `${unmappedModules.length} modules have synced libraries but no root folder.`}{' '}
          Imported content would have nowhere to go until one is defined.
        </div>
      )}

      {folders.length === 0 && !showForm && !editing && (
        <p className="text-sm text-zinc-400">
          No root folders defined yet. A root folder says where a module&apos;s content
          lives — e.g. /media/tv for TV shows.
        </p>
      )}

      <ul className="space-y-2">
        {ROOT_FOLDER_MODULE.options.map((moduleId) => {
          const moduleFolders = folders.filter((folder) => folder.moduleId === moduleId);
          const libraryCount = libraryCountByModule.get(moduleId) ?? 0;
          if (moduleFolders.length === 0 && libraryCount === 0) {
            return null;
          }
          return (
            <li
              key={moduleId}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium text-zinc-100">
                  {
                    // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the ROOT_FOLDER_MODULE enum, not user input
                    MODULE_LABEL[moduleId] ?? moduleId
                  }
                </span>
                <span className="text-xs text-zinc-500">
                  {libraryCount === 0
                    ? 'No libraries synced'
                    : `${libraryCount} synced ${libraryCount === 1 ? 'library' : 'libraries'}`}
                </span>
              </div>
              {moduleFolders.length === 0 ? (
                <p className="mt-1 text-xs text-amber-400">No root folder defined.</p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {moduleFolders.map((folder) => (
                    <li
                      key={folder.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-zinc-800/60 px-3 py-2"
                    >
                      <code className="truncate text-xs text-zinc-200">{folder.path}</code>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className={secondaryButtonClass}
                          onClick={() => {
                            setActionError(null);
                            setShowForm(false);
                            setEditing(folder);
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                          disabled={deleteMutation.isPending}
                          onClick={() => {
                            setActionError(null);
                            deleteMutation.mutate(folder.id, {
                              onSuccess: () =>
                                queryClient.invalidateQueries({ queryKey: ['root-folders'] }),
                              onError: (error) => setActionError(rootFolderErrorText(error)),
                            });
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <RootFolderForm initial={editing} onSaved={closeForm} onCancel={closeForm} />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add root folder
        </button>
      )}
    </div>
  );
}

function RootFolderForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: RootFolderDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [moduleId, setModuleId] = useState<RootFolderModule>(initial?.moduleId ?? 'tv');
  const [path, setPath] = useState(initial?.path ?? '');
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: RootFolderRequest) =>
      initial ? api.updateRootFolder(initial.id, body) : api.createRootFolder(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ moduleId, path }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['root-folders'] });
        onSaved();
      },
      onError: (err) => setError(rootFolderErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? 'Edit root folder' : 'Add root folder'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="root-folder-module" className={labelClass}>
            Module
          </label>
          <select
            id="root-folder-module"
            value={moduleId}
            onChange={(event) => setModuleId(event.target.value as RootFolderModule)}
            className={inputClass}
          >
            {ROOT_FOLDER_MODULE.options.map((option) => (
              <option key={option} value={option}>
                {
                  // eslint-disable-next-line security/detect-object-injection -- option comes from the ROOT_FOLDER_MODULE enum, not user input
                  MODULE_LABEL[option] ?? option
                }
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="root-folder-path" className={labelClass}>
            Path
          </label>
          <input
            id="root-folder-path"
            value={path}
            onChange={(event) => setPath(event.target.value)}
            required
            placeholder="/media/tv"
            className={inputClass}
          />
        </div>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ServerForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: MediaServerDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<MediaServerType>(initial?.type ?? 'plex');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<MediaServerTestResult | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: MediaServerRequest) =>
      initial
        ? api.updateMediaServer(initial.id, body)
        : api.createMediaServer(body),
  });
  const testMutation = useMutation({
    mutationFn: (body: MediaServerRequest) => api.testMediaServerConfig(body),
  });

  // Empty credential fields are omitted: on create the server rejects with
  // credential_required; on edit the stored credential is kept.
  function buildRequest(): MediaServerRequest {
    const request: MediaServerRequest = { name, type, url };
    if (token) request.token = token;
    if (type === 'jellyfin') {
      if (username) request.username = username;
      if (password) request.password = password;
    }
    return request;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(buildRequest(), {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['media-servers'] });
        onSaved();
      },
      onError: (err) => setError(apiErrorText(err)),
    });
  }

  function handleTest() {
    setError(null);
    testMutation.mutate(buildRequest(), {
      onSuccess: (result) => setTestResult(result),
      onError: (err) => {
        setTestResult(null);
        setError(apiErrorText(err));
      },
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add media server'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="server-name" className={labelClass}>
            Name
          </label>
          <input
            id="server-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="server-type" className={labelClass}>
            Type
          </label>
          <select
            id="server-type"
            value={type}
            onChange={(event) => setType(event.target.value as MediaServerType)}
            className={inputClass}
          >
            <option value="plex">Plex</option>
            <option value="jellyfin">Jellyfin</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="server-url" className={labelClass}>
          URL
        </label>
        <input
          id="server-url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          required
          type="url"
          placeholder={type === 'plex' ? 'http://plex.local:32400' : 'http://jellyfin.local:8096'}
          className={inputClass}
        />
      </div>

      {type === 'plex' ? (
        <div>
          <label htmlFor="server-token" className={labelClass}>
            Plex token {initial ? '(leave blank to keep the stored one)' : ''}
          </label>
          <input
            id="server-token"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            className={inputClass}
          />
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <label htmlFor="server-token" className={labelClass}>
              Jellyfin API key {initial ? '(leave blank to keep the stored one)' : ''}
            </label>
            <input
              id="server-token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              className={inputClass}
            />
          </div>
          <p className="text-xs text-zinc-500">
            Or sign in with a Jellyfin user — Mediarr exchanges the password for an API token
            and stores only the token, encrypted.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="server-username" className={labelClass}>
                Username
              </label>
              <input
                id="server-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="off"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="server-password" className={labelClass}>
                Password
              </label>
              <input
                id="server-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                type="password"
                autoComplete="off"
                className={inputClass}
              />
            </div>
          </div>
        </div>
      )}

      {testResult && (
        <p className={`text-sm ${testResult.ok ? 'text-emerald-400' : 'text-red-400'}`}>
          {testResultText(testResult)}
        </p>
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={testMutation.isPending}
          onClick={handleTest}
        >
          Test connection
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}