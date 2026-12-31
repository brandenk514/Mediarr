// Download-client management + connection testing (M10, issue #33) — moved
// from the old monolithic Settings.tsx into the Infrastructure tab
// (issue #206), redesigned by #598: hairline rows and the form in a dialog
// with an unsaved-changes guard. The module defaults moved out to their own
// section (DownloadClientDefaults).
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { SelectField, TextField } from '../../components/fields';
import type {
  DownloadClientDto,
  DownloadClientRequest,
  DownloadClientTestResult,
  DownloadClientType,
  RemotePathMapping,
} from '@mediarr/shared';
import {
  DOWNLOAD_CLIENT_TYPE_LABEL,
  downloadClientErrorText,
  downloadClientHealthText,
  downloadClientTestResultText,
} from './helpers';
import { ErrorMessage, ResultMessage } from '../../components/Message';
import { RowStatus, SettingsRow, SettingsSection } from './SettingsSection';
import { useDiscardGuard } from './DiscardChanges';
import { useSettingsFocus } from './settings-focus';

export function DownloadClientsManager() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const queryClient = useQueryClient();
  const clients = useQuery({
    queryKey: ['download-clients'],
    queryFn: api.downloadClients,
    enabled: isAdmin,
  });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<DownloadClientDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The manual probe's outcome, shown on its row until the next action.
  const [probeOutcome, setProbeOutcome] = useState<{
    id: string;
    text: string;
    ok: boolean;
  } | null>(null);
  const { addButtonRef, editButtonRef, returnFocus } = useSettingsFocus();

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteDownloadClient(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testDownloadClient(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <SettingsSection
      title={t('settings.infrastructure.clients.title')}
      action={
        isAdmin ? (
          <Button
            ref={addButtonRef}
            // Hidden, not unmounted, while the dialog is up: the button has to
            // still exist to take the focus back on close (#392), but a hidden
            // control is out of the accessibility tree, so it never doubles the
            // dialog's same-named submit.
            hidden={showForm}
            onClick={() => {
              setActionError(null);
              setShowForm(true);
            }}
          >
            {t('settings.infrastructure.clients.add')}
          </Button>
        ) : undefined
      }
    >
      {!isAdmin ? (
        <p className="text-sm text-ink-muted">
          {t('settings.infrastructure.clients.adminOnly')}
        </p>
      ) : (
        <>
          {clients.isError && (
            <ErrorMessage>{downloadClientErrorText(clients.error)}</ErrorMessage>
          )}

          {clients.data?.length === 0 && !showForm && editing === null && (
            <p className="text-sm text-ink-muted">
              {t('settings.infrastructure.clients.empty')}
            </p>
          )}

          <div>
            {clients.data?.map((client) => {
              const seedParts = [
                client.seedRatioLimit !== null
                  ? t('settings.infrastructure.clients.ratioPart', {
                      value: client.seedRatioLimit,
                    })
                  : null,
                client.seedLimitMinutes !== null
                  ? t('settings.infrastructure.clients.idlePart', {
                      value: client.seedLimitMinutes,
                    })
                  : null,
              ].filter((part) => part !== null);
              return (
                <SettingsRow
                  key={client.id}
                  title={client.name}
                  meta={
                    <>
                      {DOWNLOAD_CLIENT_TYPE_LABEL[client.type]}
                      {client.username !== null ? ` · ${client.username}` : ''}
                      <span className="block">{client.url}</span>
                      {seedParts.length > 0 && (
                        <span className="block">
                          {t('settings.infrastructure.clients.seedLimits', {
                            limits: seedParts.join(' · '),
                          })}
                        </span>
                      )}
                      {client.remotePathMappings.length > 0 && (
                        <span className="block">
                          {t('settings.infrastructure.clients.mappingsCount', {
                            count: client.remotePathMappings.length,
                          })}
                        </span>
                      )}
                      {client.health !== null && (
                        <span className="block">
                          {downloadClientHealthText(client.health)}
                        </span>
                      )}
                      {probeOutcome !== null && probeOutcome.id === client.id && (
                        <ResultMessage ok={probeOutcome.ok} className="text-xs">
                          {probeOutcome.text}
                        </ResultMessage>
                      )}
                    </>
                  }
                  status={
                    client.health === null ? (
                      <RowStatus tone="muted">
                        {t('settings.infrastructure.clients.notChecked')}
                      </RowStatus>
                    ) : client.health.ok ? (
                      <RowStatus tone="good">
                        {t('settings.infrastructure.connected')}
                      </RowStatus>
                    ) : (
                      <RowStatus tone="problem">
                        {t('settings.infrastructure.notResponding')}
                      </RowStatus>
                    )
                  }
                  actions={
                    <>
                      <Button
                        disabled={testMutation.isPending}
                        onClick={() => {
                          setActionError(null);
                          setProbeOutcome(null);
                          testMutation.mutate(client.id, {
                            // The probe result is persisted server-side; refetch so
                            // the health line is the single source of truth.
                            onSuccess: (result) => {
                              setProbeOutcome({
                                id: client.id,
                                text: downloadClientTestResultText(result),
                                ok: result.ok,
                              });
                              queryClient.invalidateQueries({
                                queryKey: ['download-clients'],
                              });
                            },
                            onError: (error) => setActionError(downloadClientErrorText(error)),
                          });
                        }}
                      >
                        {t('settings.infrastructure.test')}
                      </Button>
                      <Button
                        aria-label={t('settings.editNamed', { name: client.name })}
                        ref={client.id === editing?.id ? editButtonRef : undefined}
                        onClick={() => {
                          setActionError(null);
                          setShowForm(false);
                          setEditing(client);
                        }}
                      >
                        {t('settings.edit')}
                      </Button>
                      <ConfirmDeleteButton
                        itemName={client.name}
                        consequence={t('settings.infrastructure.clients.deleteConsequence')}
                        disabled={deleteMutation.isPending}
                        onConfirm={() => {
                          setActionError(null);
                          deleteMutation.mutate(client.id, {
                            onSuccess: () => {
                              queryClient.invalidateQueries({
                                queryKey: ['download-clients'],
                              });
                              // The deleted client may have been a module default.
                              queryClient.invalidateQueries({
                                queryKey: ['download-client-defaults'],
                              });
                            },
                            onError: (error) => setActionError(downloadClientErrorText(error)),
                          });
                        }}
                      />
                    </>
                  }
                />
              );
            })}
          </div>
        </>
      )}

      {actionError && <ErrorMessage>{actionError}</ErrorMessage>}

      {(showForm || editing !== null) && isAdmin && (
        <ClientFormDialog
          key={editing?.id ?? 'new'}
          initial={editing}
          onSaved={closeForm}
          onClose={closeForm}
          returnFocus={returnFocus}
        />
      )}
    </SettingsSection>
  );
}

/** The server's stored form of a URL, so equal addresses compare equal. */
function normalizeUrl(raw: string): string {
  try {
    return new URL(raw.trim()).href.replace(/\/+$/, '');
  } catch {
    return raw;
  }
}

function ClientFormDialog({
  initial,
  onSaved,
  onClose,
  returnFocus,
}: {
  initial: DownloadClientDto | null;
  onSaved: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<DownloadClientType>(initial?.type ?? 'transmission');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [username, setUsername] = useState(initial?.username ?? '');
  const [password, setPassword] = useState('');
  // Seed-limit inputs are pre-filled from the stored row, so an empty field
  // on edit means "no limit" (the server clears on an explicit null).
  const [seedRatio, setSeedRatio] = useState(
    initial !== null && initial.seedRatioLimit !== null ? String(initial.seedRatioLimit) : '',
  );
  const [seedMinutes, setSeedMinutes] = useState(
    initial !== null && initial.seedLimitMinutes !== null ? String(initial.seedLimitMinutes) : '',
  );
  // Remote path mappings (#336): the stored list seeds the rows, and the
  // form always sends the full replacement list on save.
  const [mappings, setMappings] = useState<RemotePathMapping[]>(
    initial?.remotePathMappings ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<DownloadClientTestResult | null>(null);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const saveMutation = useMutation({
    mutationKey: ['save-download-client'],
    mutationFn: (body: DownloadClientRequest) =>
      initial ? api.updateDownloadClient(initial.id, body) : api.createDownloadClient(body),
    // The refresh lives here, not on mutate(): discarding the dialog while a
    // save is in flight unmounts the form with its mutate() callbacks, and the
    // list would keep the stale rows until a reload.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['download-clients'] });
    },
  });
  const testMutation = useMutation({
    mutationFn: (body: DownloadClientRequest) => api.testDownloadClientConfig(body),
  });
  const testSavedMutation = useMutation({
    mutationFn: (id: string) => api.testDownloadClient(id),
    // The probe result is persisted server-side; refetch so the row's health
    // line follows it. Set here, not on mutate(), so it still runs when the
    // form closes before the probe ends.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['download-clients'] });
    },
  });

  const passwordBlank = password === '';
  const hasStoredPassword = initial !== null && initial.username !== null;
  const keepingStoredPassword =
    hasStoredPassword && username === initial.username && passwordBlank;
  const targetUnchanged =
    initial !== null && initial.type === type && initial.url === normalizeUrl(url);

  /**
   * Builds the request, applying the field rules client-side: the credential
   * pair is all-or-nothing unless editing with the stored username unchanged
   * and password left blank (keeping the stored password). The stored password
   * only stays valid for the stored type and URL, so it is never sent to a
   * different host (#295) — the server enforces the same rule. Seed limits are
   * positive numbers (minutes whole); on edit an empty seed field sends an
   * explicit null — that is how a stored limit gets cleared.
   */
  function buildRequest(): { ok: true; request: DownloadClientRequest } | { ok: false; error: string } {
    if (hasStoredPassword && passwordBlank && !targetUnchanged) {
      return {
        ok: false,
        error: t('settings.infrastructure.clients.errReauth'),
      };
    }
    if (!keepingStoredPassword && (username === '') !== (password === '')) {
      return { ok: false, error: t('settings.infrastructure.clients.errCredentialsPair') };
    }
    const request: DownloadClientRequest = { name, type, url };
    if (username !== '' && !keepingStoredPassword) request.username = username;
    // eslint-disable-next-line security/detect-possible-timing-attacks -- empty-string check on a user-typed field, not a secret comparison (same pattern as IndexersManager)
    if (password !== '') request.password = password;
    const ratio = seedRatio.trim();
    if (ratio !== '') {
      const parsed = Number(ratio);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { ok: false, error: t('settings.infrastructure.clients.errSeedRatio') };
      }
      request.seedRatioLimit = parsed;
    } else if (initial !== null) {
      request.seedRatioLimit = null;
    }
    const minutes = seedMinutes.trim();
    if (minutes !== '') {
      const parsed = Number(minutes);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return { ok: false, error: t('settings.infrastructure.clients.errSeedMinutes') };
      }
      request.seedLimitMinutes = parsed;
    } else if (initial !== null) {
      request.seedLimitMinutes = null;
    }
    // Remote path mappings (#336): fully empty rows are dropped (an
    // abandoned "Add mapping" click), half-filled rows are a form error;
    // the server enforces the remaining semantics (absolute paths,
    // unambiguous prefixes).
    const filled = mappings
      .map((mapping) => ({
        clientPath: mapping.clientPath.trim(),
        serverPath: mapping.serverPath.trim(),
      }))
      .filter((mapping) => mapping.clientPath !== '' || mapping.serverPath !== '');
    const seenClientPaths = new Set<string>();
    for (const mapping of filled) {
      if (mapping.clientPath === '' || mapping.serverPath === '') {
        return {
          ok: false,
          error: t('settings.infrastructure.clients.errMappingPair'),
        };
      }
      if (!mapping.clientPath.startsWith('/') || !mapping.serverPath.startsWith('/')) {
        return {
          ok: false,
          error: t('settings.infrastructure.clients.errMappingAbsolute'),
        };
      }
      if (seenClientPaths.has(mapping.clientPath)) {
        return {
          ok: false,
          error: t('settings.infrastructure.clients.errMappingDuplicate'),
        };
      }
      seenClientPaths.add(mapping.clientPath);
    }
    request.remotePathMappings = filled;
    return { ok: true, request };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const built = buildRequest();
    if (!built.ok) {
      setError(built.error);
      return;
    }
    saveMutation.mutate(built.request, {
      onSuccess: () => {
        dirtyRef.current = false;
        onSaved();
      },
      onError: (err) => setError(downloadClientErrorText(err)),
    });
  }

  // A save in flight owns the dialog: closing mid-save would drop the
  // callbacks that report its outcome, so nothing closes until it settles.
  function requestClose() {
    if (saveMutation.isPending) {
      return;
    }
    guard.requestClose();
  }

  function handleTest() {
    setError(null);
    if (keepingStoredPassword && targetUnchanged) {
      testSavedMutation.mutate(initial.id, {
        onSuccess: (result) => setTestResult(result),
        onError: (err) => {
          setTestResult(null);
          setError(downloadClientErrorText(err));
        },
      });
      return;
    }
    const built = buildRequest();
    if (!built.ok) {
      setTestResult(null);
      setError(built.error);
      return;
    }
    testMutation.mutate(built.request, {
      onSuccess: (result) => setTestResult(result),
      onError: (err) => {
        setTestResult(null);
        setError(downloadClientErrorText(err));
      },
    });
  }

  return (
    <>
      <Dialog
        title={
          initial !== null
            ? t('settings.infrastructure.clients.editTitle', { name: initial.name })
            : t('settings.infrastructure.clients.addTitle')
        }
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form onSubmit={handleSubmit} className="space-y-4" onInput={() => { dirtyRef.current = true; }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t('settings.fields.name')}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={100}
            />
            <SelectField
              label={t('settings.infrastructure.clients.type')}
              value={type}
              onChange={(event) => setType(event.target.value as DownloadClientType)}
            >
              <option value="transmission">Transmission</option>
              <option value="qbittorrent">qBittorrent</option>
            </SelectField>
          </div>

          <TextField
            label={t('settings.fields.url')}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            required
            type="url"
            placeholder={
              type === 'transmission' ? 'http://transmission.local:9091' : 'http://qbittorrent.local:8080'
            }
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t('settings.fields.username')}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
            />
            <TextField
              label={t('settings.fields.password')}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              autoComplete="off"
              hint={initial !== null ? t('settings.fields.keepStoredSecret') : undefined}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t('settings.infrastructure.clients.seedRatio')}
              value={seedRatio}
              onChange={(event) => setSeedRatio(event.target.value)}
              type="number"
              min={0}
              step="any"
              placeholder={t('settings.infrastructure.clients.seedRatioPlaceholder')}
            />
            <TextField
              label={t('settings.infrastructure.clients.seedMinutes')}
              value={seedMinutes}
              onChange={(event) => setSeedMinutes(event.target.value)}
              type="number"
              min={1}
              step={1}
              placeholder={t('settings.infrastructure.clients.seedMinutesPlaceholder')}
            />
          </div>
          <p className="text-sm text-ink-muted">
            {t('settings.infrastructure.clients.seedLimitsNote')}
          </p>

          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="block text-[15px] font-medium text-ink-soft">
                {t('settings.infrastructure.clients.mappings')}
              </span>
              <Button
                onClick={() => {
                  dirtyRef.current = true;
                  setMappings((current) => [...current, { clientPath: '', serverPath: '' }]);
                }}
              >
                {t('settings.infrastructure.clients.addMapping')}
              </Button>
            </div>
            <p className="mt-1.5 text-sm text-ink-muted">
              {t('settings.infrastructure.clients.mappingsNote')}
            </p>
            {mappings.map((mapping, index) => (
              <div
                key={index}
                className="mt-3 grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]"
              >
                <TextField
                  label={t('settings.infrastructure.clients.clientPathLabel', {
                    n: index + 1,
                  })}
                  value={mapping.clientPath}
                  onChange={(event) =>
                    setMappings((current) =>
                      current.map((entry, entryIndex) =>
                        entryIndex === index ? { ...entry, clientPath: event.target.value } : entry,
                      ),
                    )
                  }
                  placeholder="/downloads/complete"
                  maxLength={4096}
                />
                <TextField
                  label={t('settings.infrastructure.clients.serverPathLabel', {
                    n: index + 1,
                  })}
                  value={mapping.serverPath}
                  onChange={(event) =>
                    setMappings((current) =>
                      current.map((entry, entryIndex) =>
                        entryIndex === index ? { ...entry, serverPath: event.target.value } : entry,
                      ),
                    )
                  }
                  placeholder="/data/downloads/complete"
                  maxLength={4096}
                />
                <Button
                  aria-label={t('settings.infrastructure.clients.removeMappingNamed', {
                    n: index + 1,
                  })}
                  onClick={() => {
                    dirtyRef.current = true;
                    setMappings((current) =>
                      current.filter((_, rowIndex) => rowIndex !== index),
                    );
                  }}
                >
                  {t('settings.infrastructure.clients.removeMapping')}
                </Button>
              </div>
            ))}
          </div>

          {testResult && (
            <ResultMessage ok={testResult.ok}>
              {downloadClientTestResultText(testResult)}
            </ResultMessage>
          )}
          {error && <ErrorMessage>{error}</ErrorMessage>}

          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button
              disabled={testMutation.isPending || testSavedMutation.isPending}
              onClick={handleTest}
            >
              {t('settings.infrastructure.testConnection')}
            </Button>
            <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
              {initial !== null ? t('settings.save') : t('settings.infrastructure.clients.add')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}