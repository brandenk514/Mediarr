// API token management (M16, issue #221) — the General tab section that
// makes agent access usable without curl. Everyone manages their own
// bearer tokens; admins additionally get the "all users" oversight
// listing, with usernames mapped client-side through the existing
// admin-only /users endpoint. No server changes: slice A's REST surface
// already carries everything this UI needs.
import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_TOKEN_LIMIT_PER_USER, type CreateApiTokenResponse } from '@mediarr/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { ErrorMessage } from '../../components/Message';
import { useFormFocus } from '../../lib/form-focus';
import { apiTokenErrorText, inputClass, labelClass, secondaryButtonClass } from './helpers';

type TokenScope = 'own' | 'all';

function scopeButtonClass(active: boolean): string {
  return `rounded-lg border px-3 py-1.5 text-sm transition ${
    active
      ? 'border-indigo-500 bg-indigo-950 text-indigo-200'
      : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800'
  }`;
}

export function ApiTokensManager() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [scope, setScope] = useState<TokenScope>('own');
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  // The plaintext token the create response carried — shown exactly once,
  // then gone for good (the server stores only a SHA-256 digest).
  const [created, setCreated] = useState<CreateApiTokenResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const formFocus = useFormFocus(showForm ? 'new' : null);

  // Keyed by user: the query cache outlives a logout, and the next user must
  // not see the previous one's tokens while their own listing loads.
  const tokens = useQuery({
    queryKey: ['api-tokens', user?.id, scope],
    queryFn: () => api.apiTokens(scope),
    enabled: user !== null,
  });
  // The all-users listing carries user ids only; the admin-only /users
  // endpoint maps them to usernames. Tokens of deleted users cannot exist
  // (the FK cascade removes them), so a missing mapping is defense in depth.
  const users = useQuery({
    queryKey: ['users'],
    queryFn: api.users,
    enabled: isAdmin && scope === 'all',
  });
  const usernameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const listed of users.data ?? []) {
      map.set(listed.id, listed.username);
    }
    return map;
  }, [users.data]);

  const createMutation = useMutation({
    mutationFn: api.createApiToken,
    onSuccess: (response) => {
      setCreated(response);
      setCopied(false);
      setName('');
      setShowForm(false);
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    },
    onError: (error) => setActionError(apiTokenErrorText(error)),
  });

  const revokeMutation = useMutation({
    mutationFn: api.revokeApiToken,
    onSuccess: (_result, id) => {
      // A revoked token must not stay on offer as "copy it now".
      setCreated((current) => (current?.token.id === id ? null : current));
      queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    },
    onError: (error) => setActionError(apiTokenErrorText(error)),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActionError(null);
    createMutation.mutate({ name });
  }

  async function copyPlaintext() {
    if (created === null) return;
    try {
      await navigator.clipboard.writeText(created.plaintext);
      setCopied(true);
    } catch {
      setActionError(
        'The clipboard is unavailable — select the token text and copy it manually.',
      );
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        Tokens let AI agents and scripts sign in to Mediarr as you — the MCP
        endpoint at{' '}
        <code className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-200">
          /api/v1/mcp
        </code>{' '}
        and the REST API. Each token acts with your permissions and can be
        revoked at any time.{' '}
        <a
          href="https://brandenk514.github.io/Mediarr/mcp.html"
          className="text-indigo-400 underline-offset-2 hover:underline"
        >
          Agent-access docs
        </a>
        .
      </p>

      {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}

      {created !== null && (
        <div className="space-y-2 rounded-lg border border-indigo-900 bg-indigo-950/40 p-4">
          <p className="text-sm font-medium text-indigo-200">
            Token &ldquo;{created.token.name}&rdquo; created — copy it now.
          </p>
          <p className="text-sm text-zinc-400">
            This is the only time the full token is shown; Mediarr stores a
            hash and cannot display it again.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 font-mono text-sm break-all text-zinc-100">
              {created.plaintext}
            </code>
            <button type="button" className={secondaryButtonClass} onClick={copyPlaintext}>
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={() => setCreated(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        {isAdmin ? (
          <div className="flex gap-1" role="group" aria-label="Token listing">
            <button
              type="button"
              aria-pressed={scope === 'own'}
              className={scopeButtonClass(scope === 'own')}
              onClick={() => setScope('own')}
            >
              Mine
            </button>
            <button
              type="button"
              aria-pressed={scope === 'all'}
              className={scopeButtonClass(scope === 'all')}
              onClick={() => setScope('all')}
            >
              All users
            </button>
          </div>
        ) : (
          <span aria-hidden="true" />
        )}
        {!showForm && (
          <button
            ref={formFocus.addButtonRef}
            type="button"
            className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
            onClick={(event) => {
              formFocus.openedFrom(event.currentTarget);
              setActionError(null);
              setShowForm(true);
            }}
          >
            New token
          </button>
        )}
      </div>

      {showForm && (
        <div ref={formFocus.formRef}>
          <form
            onSubmit={handleSubmit}
            className="max-w-md space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
          >
            <div>
              <label htmlFor="new-token-name" className={labelClass}>
                Token name
              </label>
              <input
                id="new-token-name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={100}
                placeholder="e.g. Home assistant"
                className={inputClass}
              />
            </div>
            <p className="text-xs text-zinc-500">
              Up to {API_TOKEN_LIMIT_PER_USER} tokens per user. The full token is
              shown once, right after creation.
            </p>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={createMutation.isPending}
                className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
              >
                Create token
              </button>
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => {
                  setActionError(null);
                  setShowForm(false);
                  setName('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {tokens.isError && <ErrorMessage>{apiTokenErrorText(tokens.error)}</ErrorMessage>}

      {tokens.data !== undefined && tokens.data.length === 0 && (
        <p className="text-sm text-zinc-500">
          No tokens yet — create one to let an agent or script sign in.
        </p>
      )}

      <ul className="space-y-2">
        {(tokens.data ?? []).map((token) => (
          <li
            key={token.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium text-zinc-100">{token.name}</span>
                {scope === 'all' && (
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {usernameById.get(token.userId) ?? 'unknown user'}
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-500">
                <code className="font-mono">{token.tokenPrefix}…</code> · created{' '}
                {new Date(token.createdAt).toLocaleDateString()} ·{' '}
                {token.lastUsedAt === null
                  ? 'never used'
                  : `last used ${new Date(token.lastUsedAt).toLocaleString()}`}
              </p>
            </div>
            <ConfirmDeleteButton
              itemName={token.name}
              consequence="Agents and scripts signing in with this token lose access immediately."
              disabled={revokeMutation.isPending}
              onConfirm={() => {
                setActionError(null);
                revokeMutation.mutate(token.id);
              }}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}