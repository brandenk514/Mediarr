// API token management (M16, issue #221) — the General tab section that
// makes agent access usable without curl. Everyone manages their own
// bearer tokens; admins additionally get the "all users" oversight
// listing, with usernames mapped client-side through the existing
// admin-only /users endpoint. No server changes: slice A's REST surface
// already carries everything this UI needs. Redesigned by #598: the create
// form is a dialog, the listing is hairline rows.
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { API_TOKEN_LIMIT_PER_USER, type CreateApiTokenResponse } from '@mediarr/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { ErrorMessage } from '../../components/Message';
import { TextField } from '../../components/fields';
import { ViewPills } from '../../components/ViewPills';
import { apiTokenErrorText } from './helpers';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { useDiscardGuard } from './DiscardChanges';

type TokenScope = 'own' | 'all';

export function ApiTokensManager() {
  const { t } = useTranslation();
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
  const newTokenButtonRef = useRef<HTMLButtonElement>(null);
  const guard = useDiscardGuard(() => name !== '', () => {
    setShowForm(false);
    setName('');
    // The create error belongs to the form that is going away with it.
    setActionError(null);
  });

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
      setActionError(t('settings.general.apiTokens.clipboardError'));
    }
  }

  return (
    <SettingsSection
      title={t('settings.general.apiTokens.title')}
      description={
        <>
          {t('settings.general.apiTokens.description')}{' '}
          <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-sm text-ink">
            /api/v1/mcp
          </code>
          . {t('settings.general.apiTokens.permissions')}{' '}
          <a
            href="https://brandenk514.github.io/Mediarr/mcp.html"
            className="text-accent-ink underline-offset-2 hover:underline"
            target="_blank"
            rel="noreferrer"
          >
            {t('settings.general.apiTokens.guide')}
          </a>
          .
        </>
      }
      action={
        <Button
          ref={newTokenButtonRef}
          // Hidden, not unmounted, while the dialog is up: the button has to
          // still exist to take the focus back on close (#392, #598 review),
          // and a hidden control is out of the accessibility tree, so it
          // never doubles the dialog's same-named submit.
          hidden={showForm}
          onClick={() => {
            setActionError(null);
            setName('');
            setShowForm(true);
          }}
        >
          {t('settings.general.apiTokens.new')}
        </Button>
      }
    >
      {actionError !== null && <ErrorMessage>{actionError}</ErrorMessage>}

      {created !== null && (
        <div className="space-y-2 rounded-lg border border-line bg-surface p-4">
          <p className="text-[15px] font-semibold text-ink">
            {t('settings.general.apiTokens.createdTitle', { name: created.token.name })}
          </p>
          <p className="text-sm text-ink-muted">
            {t('settings.general.apiTokens.createdBody')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 rounded-md bg-field px-3 py-2 font-mono text-sm break-all text-ink">
              {created.plaintext}
            </code>
            <Button onClick={copyPlaintext}>{copied ? t('common.copied') : t('common.copy')}</Button>
            <Button onClick={() => setCreated(null)}>{t('common.dismiss')}</Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        {isAdmin ? (
          <ViewPills
            label={t('settings.general.apiTokens.listing')}
            views={[
              { id: 'own', label: t('settings.general.apiTokens.mine') },
              { id: 'all', label: t('settings.general.apiTokens.allUsers') },
            ]}
            value={scope}
            onChange={setScope}
          />
        ) : (
          <span aria-hidden="true" />
        )}
      </div>

      {tokens.isError && <ErrorMessage>{apiTokenErrorText(tokens.error)}</ErrorMessage>}

      {tokens.data !== undefined && tokens.data.length === 0 && (
        <p className="text-sm text-ink-muted">{t('settings.general.apiTokens.empty')}</p>
      )}

      <div>
        {(tokens.data ?? []).map((token) => (
          <SettingsRow
            key={token.id}
            title={token.name}
            meta={
              <>
                {scope === 'all' && (
                  <>
                    <span>
                      {usernameById.get(token.userId) ??
                        t('settings.general.apiTokens.unknownUser')}
                    </span>
                    {' · '}
                  </>
                )}
                <code className="font-mono">{token.tokenPrefix}…</code> ·{' '}
                {t('settings.general.apiTokens.created', {
                  date: new Date(token.createdAt).toLocaleDateString(),
                })}{' '}
                ·{' '}
                {token.lastUsedAt === null
                  ? t('settings.general.apiTokens.neverUsed')
                  : t('settings.general.apiTokens.lastUsed', {
                      when: new Date(token.lastUsedAt).toLocaleString(),
                    })}
              </>
            }
            actions={
              <ConfirmDeleteButton
                itemName={token.name}
                consequence={t('settings.general.apiTokens.revokeConsequence')}
                disabled={revokeMutation.isPending}
                onConfirm={() => {
                  setActionError(null);
                  revokeMutation.mutate(token.id);
                }}
              />
            }
          />
        ))}
      </div>

      {showForm && (
        <>
        <Dialog
          title={t('settings.general.apiTokens.createTitle')}
          onClose={guard.requestClose}
          returnFocus={newTokenButtonRef}
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            <TextField
              label={t('settings.general.apiTokens.nameField')}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={100}
              placeholder={t('settings.general.apiTokens.namePlaceholder')}
              hint={t('settings.general.apiTokens.nameHint', {
                limit: API_TOKEN_LIMIT_PER_USER,
              })}
              autoFocus
            />
            <div className="flex flex-wrap justify-end gap-2.5">
              <Button onClick={guard.requestClose}>{t('common.cancel')}</Button>
              <Button type="submit" variant="accent" disabled={createMutation.isPending}>
                {t('settings.general.apiTokens.create')}
              </Button>
            </div>
          </form>
        </Dialog>
        {guard.dialog}
        </>
      )}
    </SettingsSection>
  );
}