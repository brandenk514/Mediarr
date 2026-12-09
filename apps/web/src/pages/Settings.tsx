import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import type {
  MediaServerDto,
  MediaServerHealth,
  MediaServerRequest,
  MediaServerTestResult,
  MediaServerType,
} from '@mediarr/shared';

const TYPE_LABEL: Record<MediaServerType, string> = { plex: 'Plex', jellyfin: 'Jellyfin' };

function apiErrorText(error: unknown): string {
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

function testResultText(result: MediaServerTestResult): string {
  if (result.ok) {
    const detail = [result.serverName, result.version].filter((part) => part !== undefined).join(' · ');
    return detail.length > 0 ? `Connected — ${detail}` : 'Connected';
  }
  return probeMessageText(result.message);
}

function healthText(health: MediaServerHealth): string {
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
        <h2 className="mb-2 text-lg font-semibold">Media servers</h2>
        {isAdmin ? (
          <MediaServersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage media servers.</p>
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