// Indexer management (M4, issues #79/#80) + the indexer form — moved
// verbatim from the old monolithic Settings.tsx into the Infrastructure
// tab (issue #206), redesigned by #598: hairline rows, the form in a dialog
// with an unsaved-changes guard, and the Cloudflare solver as one of the
// section's rows.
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
  IndexerDefinitionDto,
  IndexerDto,
  IndexerProtocol,
  IndexerRequest,
} from '@mediarr/shared';
import {
  INDEXER_PROTOCOL_LABEL,
  indexerCategoriesText,
  indexerErrorText,
  indexerHealthText,
  indexerRefetchInterval,
  indexerTestResultText,
  parseIndexerCategories,
} from './helpers';
import { ErrorMessage, ResultMessage } from '../../components/Message';
import { RowStatus, SettingsRow, SettingsSection } from './SettingsSection';
import { FlareSolverrSettings } from './FlareSolverrSettings';
import { useDiscardGuard } from './DiscardChanges';
import { useSettingsFocus } from './settings-focus';

export function IndexersManager() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const queryClient = useQueryClient();
  // The server checks a just-saved indexer in the background; polling picks
  // that outcome up. Polling pauses when the tab is hidden (react-query
  // default).
  const indexers = useQuery({
    queryKey: ['indexers'],
    queryFn: api.indexers,
    enabled: isAdmin,
    refetchInterval: (query) => indexerRefetchInterval(query.state.data),
  });
  // Built-in scraper definitions (#244) feed the definition picker and the
  // site label on scraper rows.
  const definitions = useQuery({
    queryKey: ['indexer-definitions'],
    queryFn: api.indexerDefinitions,
    enabled: isAdmin,
  });
  const definitionNames = new Map(
    (definitions.data ?? []).map((definition) => [definition.id, definition.displayName]),
  );
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<IndexerDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The manual probe's outcome, shown on its row until the next action.
  const [probeOutcome, setProbeOutcome] = useState<{
    id: string;
    text: string;
    ok: boolean;
  } | null>(null);
  const { addButtonRef, editButtonRef, returnFocus } = useSettingsFocus();

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteIndexer(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testIndexer(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <SettingsSection
      title={t('settings.infrastructure.indexers.title')}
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
            {t('settings.infrastructure.indexers.add')}
          </Button>
        ) : undefined
      }
    >
      {!isAdmin ? (
        <p className="text-sm text-ink-muted">
          {t('settings.infrastructure.indexers.adminOnly')}
        </p>
      ) : (
        <>
          {indexers.isError && (
            <ErrorMessage>{indexerErrorText(indexers.error)}</ErrorMessage>
          )}

          {indexers.data?.length === 0 && !showForm && editing === null && (
            <p className="text-sm text-ink-muted">
              {t('settings.infrastructure.indexers.empty')}
            </p>
          )}

          <div>
            {indexers.data?.map((indexer) => {
              return (
                <SettingsRow
                  key={indexer.id}
                  title={indexer.name}
                  meta={
                    <>
                      {/* Feed indexers carry no category vocabulary (#243) and
                       scraper rows carry a definition instead (#244) — the
                       category summary would misdescribe both. */}
                      {INDEXER_PROTOCOL_LABEL[indexer.protocol]}
                      {indexer.protocol === 'scraper'
                        ? ` · ${
                            indexer.definition !== null
                              ? (definitionNames.get(indexer.definition) ?? indexer.definition)
                              : t('settings.infrastructure.indexers.noDefinition')
                          }`
                        : indexer.protocol === 'rss'
                          ? ''
                          : ` · ${indexerCategoriesText(indexer.categories)}`}
                      <span className="block">{indexer.baseUrl}</span>
                      {!indexer.enabled && (
                        <span className="block">
                          {t('settings.infrastructure.indexers.disabledNote')}
                        </span>
                      )}
                      {indexer.enabled && indexer.health !== null && (
                        <span className="block">
                          {indexerHealthText(indexer.health)}
                        </span>
                      )}
                      {probeOutcome !== null && probeOutcome.id === indexer.id && (
                        <ResultMessage ok={probeOutcome.ok} className="text-xs">
                          {probeOutcome.text}
                        </ResultMessage>
                      )}
                    </>
                  }
                  status={
                    !indexer.enabled ? (
                      <RowStatus tone="muted">
                        {t('settings.infrastructure.indexers.off')}
                      </RowStatus>
                    ) : indexer.health === null ? (
                      <RowStatus tone="muted">
                        {t('settings.infrastructure.indexers.notChecked')}
                      </RowStatus>
                    ) : indexer.health.ok ? (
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
                          testMutation.mutate(indexer.id, {
                            // The probe result is persisted server-side; refetch so
                            // the health line is the single source of truth.
                            onSuccess: (result) => {
                              setProbeOutcome({
                                id: indexer.id,
                                text: indexerTestResultText(result),
                                ok: result.ok,
                              });
                              queryClient.invalidateQueries({ queryKey: ['indexers'] });
                            },
                            onError: (error) => setActionError(indexerErrorText(error)),
                          });
                        }}
                      >
                        {t('settings.infrastructure.test')}
                      </Button>
                      <Button
                        aria-label={t('settings.editNamed', { name: indexer.name })}
                        ref={indexer.id === editing?.id ? editButtonRef : undefined}
                        onClick={() => {
                          setActionError(null);
                          setShowForm(false);
                          setEditing(indexer);
                        }}
                      >
                        {t('settings.edit')}
                      </Button>
                      <ConfirmDeleteButton
                        itemName={indexer.name}
                        consequence={t('settings.infrastructure.indexers.deleteConsequence')}
                        disabled={deleteMutation.isPending}
                        onConfirm={() => {
                          setActionError(null);
                          deleteMutation.mutate(indexer.id, {
                            onSuccess: () =>
                              queryClient.invalidateQueries({ queryKey: ['indexers'] }),
                            onError: (error) => setActionError(indexerErrorText(error)),
                          });
                        }}
                      />
                    </>
                  }
                />
              );
            })}
            <FlareSolverrSettings />
          </div>
        </>
      )}

      {actionError && <ErrorMessage>{actionError}</ErrorMessage>}

      {(showForm || editing !== null) && isAdmin && (
        <IndexerFormDialog
          key={editing?.id ?? 'new'}
          initial={editing}
          definitions={definitions.data ?? []}
          onSaved={closeForm}
          onClose={closeForm}
          returnFocus={returnFocus}
        />
      )}
    </SettingsSection>
  );
}

function IndexerFormDialog({
  initial,
  definitions,
  onSaved,
  onClose,
  returnFocus,
}: {
  initial: IndexerDto | null;
  /** Built-in scraper definitions (#244) the picker lists. */
  definitions: IndexerDefinitionDto[];
  onSaved: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [protocol, setProtocol] = useState<IndexerProtocol>(initial?.protocol ?? 'torznab');
  const [definitionId, setDefinitionId] = useState(initial?.definition ?? '');
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [categoriesInput, setCategoriesInput] = useState(
    initial !== null ? initial.categories.join(', ') : '',
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);
  // Feed indexers (#243) keyless-public first: no key field (the stored-key
  // slot stays reserved for a future private-feed decision) and no category
  // field (raw feeds carry no category vocabulary — relevance comes from
  // which feed is configured).
  const isRss = protocol === 'rss';
  // Scraper rows (#244) are public-site shapes like feeds: no key field
  // (definitions carry no auth) and no category field (the definition's
  // per-media-type mapping drives the search URL).
  const isScraper = protocol === 'scraper';
  const activeDefinition = definitions.find((definition) => definition.id === definitionId);
  const urlPlaceholder = isRss
    ? 'https://tracker.example.org/rss?cat=5040'
    : isScraper
      ? (activeDefinition?.defaultBaseUrl ?? 'https://tracker.example.org')
      : 'https://indexers.example.org/api';

  const saveMutation = useMutation({
    mutationKey: ['save-indexer'],
    mutationFn: (body: IndexerRequest) =>
      initial ? api.updateIndexer(initial.id, body) : api.createIndexer(body),
    // The refresh lives here, not on mutate(): discarding the dialog while a
    // save is in flight unmounts the form with its mutate() callbacks, and the
    // list would keep the stale rows until a reload.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['indexers'] });
    },
  });

  // A blank API key creates a public (keyless) indexer; on edit it keeps
  // the stored one.
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (isScraper && definitionId === '') {
      setError(t('settings.infrastructure.indexers.pickDefinition'));
      return;
    }
    // Scraper (#244) and RSS (#243) rows carry no categories: skip the hidden
    // field so stale text can't leak into the request or block saving.
    let categories: number[] = [];
    if (!isScraper && !isRss) {
      const parsed = parseIndexerCategories(categoriesInput);
      if (!parsed.ok) {
        setError(t('settings.infrastructure.indexers.categoriesInvalid'));
        return;
      }
      categories = parsed.categories;
    }
    const request: IndexerRequest = { name, protocol, baseUrl, categories, enabled };
    if (isScraper) {
      request.definition = definitionId;
    }
    if (apiKey !== '') {
      request.apiKey = apiKey;
    }
    saveMutation.mutate(request, {
      onSuccess: () => {
        dirtyRef.current = false;
        onSaved();
      },
      onError: (err) => setError(indexerErrorText(err)),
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

  return (
    <>
      <Dialog
        title={
          initial !== null
            ? t('settings.infrastructure.indexers.editTitle', { name: initial.name })
            : t('settings.infrastructure.indexers.addTitle')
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
              label={t('settings.infrastructure.indexers.protocol')}
              value={protocol}
              onChange={(event) => setProtocol(event.target.value as IndexerProtocol)}
            >
              <option value="torznab">Torznab</option>
              <option value="newznab">Newznab</option>
              <option value="rss">RSS</option>
              <option value="scraper">Scraper</option>
            </SelectField>
          </div>

          {isScraper && (
            <div className="space-y-2">
              <SelectField
                label={t('settings.infrastructure.indexers.definition')}
                value={definitionId}
                required
                onChange={(event) => {
                  const nextId = event.target.value;
                  setDefinitionId(nextId);
                  // Seeding the base URL: on create the definition's default
                  // site fills the field (the user can still point it at a
                  // mirror); on edit the stored URL wins.
                  if (initial === null) {
                    const next = definitions.find((definition) => definition.id === nextId);
                    if (next !== undefined) {
                      setBaseUrl(next.defaultBaseUrl);
                    }
                  }
                }}
              >
                <option value="" disabled>
                  {t('settings.infrastructure.indexers.pickDefinitionOption')}
                </option>
                {definitions.map((definition) => (
                  <option key={definition.id} value={definition.id}>
                    {definition.displayName}
                    {definition.needsSolver === true
                      ? ` (${t('settings.infrastructure.indexers.cloudflareProtected')})`
                      : ''}
                  </option>
                ))}
              </SelectField>
              <p className="text-sm text-ink-muted">
                {t('settings.infrastructure.indexers.definitionNote')}
              </p>
              {activeDefinition?.needsSolver === true && (
                <p className="text-sm text-accent-ink">
                  {t('settings.infrastructure.indexers.needsSolverNote')}
                </p>
              )}
              {activeDefinition?.categories !== undefined && (
                <p className="text-sm text-ink-muted">
                  {t('settings.infrastructure.indexers.definitionCategories', {
                    mapping: Object.entries(activeDefinition.categories)
                      .map(([mediaType, value]) => `${mediaType} → ${String(value)}`)
                      .join(', '),
                  })}
                </p>
              )}
            </div>
          )}

          <TextField
            label={
              isRss
                ? t('settings.infrastructure.indexers.feedUrl')
                : t('settings.fields.baseUrl')
            }
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            required
            type="url"
            placeholder={urlPlaceholder}
            hint={isRss ? t('settings.infrastructure.indexers.feedNote') : undefined}
          />

          {!isRss && !isScraper && (
            <TextField
              label={t('settings.infrastructure.indexers.apiKey')}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              autoComplete="off"
              hint={
                initial !== null
                  ? t('settings.fields.keepStoredSecret')
                  : t('settings.infrastructure.indexers.publicNote')
              }
            />
          )}

          {!isRss && !isScraper && (
            <TextField
              label={t('settings.infrastructure.indexers.categories')}
              value={categoriesInput}
              onChange={(event) => setCategoriesInput(event.target.value)}
              placeholder={t('settings.infrastructure.indexers.categoriesPlaceholder')}
              hint={t('settings.infrastructure.indexers.categoriesNote')}
            />
          )}

          <label className="flex items-center gap-3 text-base font-semibold text-ink">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="size-5 rounded border-line-control bg-field accent-accent"
            />
            {t('settings.infrastructure.indexers.enabledNote')}
          </label>

          {error && <ErrorMessage>{error}</ErrorMessage>}

          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
              {initial !== null ? t('settings.save') : t('settings.infrastructure.indexers.add')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}