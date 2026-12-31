// Shared quality-profile manager (issue #206) — one parameterized component
// replacing the four near-copies (TV #109/#112, movies #37/#38, music
// #41/#42, books #45/#46), redesigned by #598: hairline rows and the editor
// in a dialog with an unsaved-changes guard (docs/design/settings-tv.webp).
// The per-module API surface, query keys, quality vocabulary and wording
// live in module-config.ts; the wire behavior — including the seeded
// default's delete protection — is unchanged from the originals.
import { Fragment, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { Switch } from '../../components/Switch';
import { TextField } from '../../components/fields';
import type {
  ProfileFields,
  QualityProfilesConfig,
} from './module-config';
import { ErrorMessage } from '../../components/Message';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { useDiscardGuard } from './DiscardChanges';
import { useSettingsFocus } from './settings-focus';

export function QualityProfilesManager<
  TProfile extends ProfileFields<TQuality>,
  TQuality,
  TRequest,
>({ config }: { config: QualityProfilesConfig<TProfile, TQuality, TRequest> }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const profiles = useQuery({ queryKey: config.queryKey, queryFn: config.list });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<TProfile | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { addButtonRef, editButtonRef, returnFocus } = useSettingsFocus();

  const deleteMutation = useMutation({
    mutationFn: (id: string) => config.remove(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <SettingsSection
      title={t('settings.tabs.qualityProfiles.title')}
      description={config.description}
      action={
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
          {t('settings.tabs.qualityProfiles.add')}
        </Button>
      }
    >
      {profiles.isError && (
        <ErrorMessage>{config.errorText(profiles.error)}</ErrorMessage>
      )}

      <div>
        {profiles.data?.map((profile) => {
          const labels = profile.qualities
            .map((quality) => config.qualityLabel(quality))
            .filter((label): label is string => label !== null);
          return (
            <SettingsRow
              key={profile.id}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {profile.name}
                  {profile.isDefault && (
                    <span className="rounded-full bg-raised px-2 py-0.5 text-xs text-ink-soft">
                      {t('settings.tabs.qualityProfiles.defaultBadge')}
                    </span>
                  )}
                </span>
              }
              meta={
                <>
                  {labels.join(t('settings.tabs.qualityProfiles.listSeparator'))}
                  {` · ${
                    profile.upgradeAllowed
                      ? t('settings.tabs.qualityProfiles.upgradesAllowed')
                      : t('settings.tabs.qualityProfiles.noUpgrades')
                  }`}
                </>
              }
              actions={
                <>
                  <Button
                    aria-label={t('settings.editNamed', { name: profile.name })}
                    ref={profile.id === editing?.id ? editButtonRef : undefined}
                    onClick={() => {
                      setActionError(null);
                      setShowForm(false);
                      setEditing(profile);
                    }}
                  >
                    {t('settings.edit')}
                  </Button>
                  {!profile.isDefault && (
                    <ConfirmDeleteButton
                      itemName={profile.name}
                      consequence={t('settings.tabs.qualityProfiles.deleteConsequence')}
                      disabled={deleteMutation.isPending}
                      onConfirm={() => {
                        setActionError(null);
                        deleteMutation.mutate(profile.id, {
                          onSuccess: () =>
                            queryClient.invalidateQueries({ queryKey: config.queryKey }),
                          onError: (error) => setActionError(config.errorText(error)),
                        });
                      }}
                    />
                  )}
                </>
              }
            />
          );
        })}
      </div>

      {actionError && <ErrorMessage>{actionError}</ErrorMessage>}

      {(showForm || editing !== null) && (
        <QualityProfileDialog
          key={editing?.id ?? 'new'}
          config={config}
          initial={editing}
          onSaved={closeForm}
          onClose={closeForm}
          returnFocus={returnFocus}
        />
      )}
    </SettingsSection>
  );
}

function QualityProfileDialog<
  TProfile extends ProfileFields<TQuality>,
  TQuality,
  TRequest,
>({
  config,
  initial,
  onSaved,
  onClose,
  returnFocus,
}: {
  config: QualityProfilesConfig<TProfile, TQuality, TRequest>;
  initial: TProfile | null;
  onSaved: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [qualities, setQualities] = useState<TQuality[]>(initial?.qualities ?? []);
  const [upgradeAllowed, setUpgradeAllowed] = useState(initial?.upgradeAllowed ?? true);
  const [error, setError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const listRef = useRef<HTMLOListElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  // The button to focus once the list has changed: the pressed one goes away
  // with its row, is disabled at either end, or loses the focus as it moves.
  const focusNext = useRef<{ row: number; button: 'up' | 'down' | 'remove' | 'chip' } | null>(null);
  useLayoutEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === null) return;
    const chips = [...(pickerRef.current?.querySelectorAll('button') ?? [])];
    const rows = [...(listRef.current?.children ?? [])];
    const row = rows[Math.min(next.row, rows.length - 1)];
    const target =
      next.button === 'chip'
        ? (chips[Math.min(next.row, chips.length - 1)] ??
          rows.at(-1)?.querySelector<HTMLElement>('[data-move="remove"]'))
        : (row?.querySelector<HTMLElement>(`[data-move="${next.button}"]:enabled`) ??
          row?.querySelector<HTMLElement>('[data-move]:enabled') ??
          pickerRef.current?.querySelector<HTMLElement>('button:enabled'));
    target?.focus();
  }, [qualities]);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const saveMutation = useMutation({
    mutationKey: ['save', ...config.queryKey],
    mutationFn: (body: TRequest) =>
      initial ? config.update(initial.id, body) : config.create(body),
    // The refresh lives here, not on mutate(): discarding the dialog while a
    // save is in flight unmounts the form with its mutate() callbacks, and the
    // list would keep the stale rows until a reload.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: config.queryKey });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(
      config.buildRequest(name, qualities, upgradeAllowed),
      {
        onSuccess: () => {
          dirtyRef.current = false;
          onSaved();
        },
        onError: (err) => setError(config.errorText(err)),
      },
    );
  }

  // A save in flight owns the dialog: closing mid-save would drop the
  // callbacks that report its outcome, so nothing closes until it settles.
  function requestClose() {
    if (saveMutation.isPending) {
      return;
    }
    guard.requestClose();
  }

  const selected = new Set(qualities.map(config.qualityKey));
  const available = config.catalogQualities().filter(
    (quality) => !selected.has(config.qualityKey(quality)),
  );
  // The module vocabulary as words for the sentences around it.
  const noun =
    config.itemNoun === 'quality'
      ? t('settings.tabs.qualityProfiles.wordQuality')
      : t('settings.tabs.qualityProfiles.wordFormat');
  const nounPlural =
    config.itemNoun === 'quality'
      ? t('settings.tabs.qualityProfiles.wordQualityPlural')
      : t('settings.tabs.qualityProfiles.wordFormatPlural');

  return (
    <>
      <Dialog
        title={
          initial !== null
            ? t('settings.tabs.qualityProfiles.editTitle', { name: initial.name })
            : t('settings.tabs.qualityProfiles.addTitle')
        }
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form onSubmit={handleSubmit} className="space-y-4" onInput={() => { dirtyRef.current = true; }}>
          <TextField
            label={t('settings.fields.name')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
          />

          <div className="space-y-2">
            <p className="text-sm text-ink-muted">
              {t('settings.tabs.qualityProfiles.gridHint')}
            </p>
            {config.grid !== undefined && (
              <QualityPickerGrid
                config={config}
                pickerRef={pickerRef}
                qualities={qualities}
                onToggle={(quality) => {
                  dirtyRef.current = true;
                  setQualities((list) =>
                    list.some((existing) => config.qualityKey(existing) === config.qualityKey(quality))
                      ? config.removeQuality(list, quality)
                      : config.addQuality(list, quality),
                  );
                }}
              />
            )}
            {config.grid === undefined && (
              <div ref={pickerRef} className="flex flex-wrap gap-1.5">
                {available.map((quality, index) => (
                  <button
                    key={config.qualityKey(quality)}
                    type="button"
                    className="rounded-full border border-line-control/60 px-2.5 py-1 text-xs text-ink-soft motion-safe:transition-colors hover:bg-raised"
                    onClick={() => {
                      dirtyRef.current = true;
                      setQualities((list) => config.addQuality(list, quality));
                      focusNext.current = { row: index, button: 'chip' };
                    }}
                  >
                    + {config.qualityLabel(quality)}
                  </button>
                ))}
                {available.length === 0 && (
                  <span className="text-xs text-ink-muted">
                    {t('settings.tabs.qualityProfiles.allAdded', { item: nounPlural })}
                  </span>
                )}
              </div>
            )}
            <span className="block text-[15px] font-medium text-ink-soft">
              {t('settings.tabs.qualityProfiles.allowedList', { item: nounPlural })}
            </span>
            {qualities.length === 0 ? (
              <p className="text-sm text-problem">
                {t('settings.tabs.qualityProfiles.needOne', { item: noun })}
              </p>
            ) : (
              <ol ref={listRef} className="space-y-1.5">
                {qualities.map((quality, index) => {
                  const label = config.qualityLabel(quality) ?? '';
                  return (
                    // On a phone the name takes the row and the buttons wrap
                    // under it, instead of squeezing it over four lines.
                    <li
                      key={config.qualityKey(quality)}
                      className="flex flex-col gap-2 rounded-md bg-raised px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-2"
                    >
                      <span className="min-w-0 text-sm text-ink">
                        {index + 1}. {label}
                      </span>
                      <span className="flex gap-1.5">
                        <Button
                          disabled={index === 0}
                          data-move="up"
                          aria-label={t('settings.tabs.qualityProfiles.moveUpNamed', {
                            item: label,
                          })}
                          onClick={() => {
                            dirtyRef.current = true;
                            setQualities((list) => config.moveQuality(list, index, -1));
                            focusNext.current = { row: index - 1, button: 'up' };
                          }}
                        >
                          {t('settings.tabs.qualityProfiles.moveUp')}
                        </Button>
                        <Button
                          disabled={index === qualities.length - 1}
                          data-move="down"
                          aria-label={t('settings.tabs.qualityProfiles.moveDownNamed', {
                            item: label,
                          })}
                          onClick={() => {
                            dirtyRef.current = true;
                            setQualities((list) => config.moveQuality(list, index, 1));
                            focusNext.current = { row: index + 1, button: 'down' };
                          }}
                        >
                          {t('settings.tabs.qualityProfiles.moveDown')}
                        </Button>
                        <Button
                          data-move="remove"
                          aria-label={t('settings.tabs.qualityProfiles.removeNamed', {
                            item: label,
                          })}
                          onClick={() => {
                            dirtyRef.current = true;
                            setQualities((list) => config.removeQuality(list, quality));
                            focusNext.current = { row: index, button: 'remove' };
                          }}
                        >
                          {t('settings.tabs.qualityProfiles.remove')}
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          <Switch
            label={t('settings.tabs.qualityProfiles.upgradeLabel')}
            checked={upgradeAllowed}
            onChange={(checked) => {
              setUpgradeAllowed(checked);
              dirtyRef.current = true;
            }}
          />

          {error && <ErrorMessage>{error}</ErrorMessage>}

          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button
              type="submit"
              variant="accent"
              disabled={saveMutation.isPending || qualities.length === 0}
            >
              {initial !== null ? t('settings.save') : t('settings.tabs.qualityProfiles.addTitle')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}

/**
 * The resolution-by-source picker from docs/design/settings-tv.webp: one cell
 * per catalog pair. A click allows the pair and shows its rank in the ordered
 * list below; a second click takes it back out. Format-based modules have no
 * such vocabulary and keep the chip row instead.
 */
function QualityPickerGrid<
  TProfile extends ProfileFields<TQuality>,
  TQuality,
  TRequest,
>({
  config,
  qualities,
  onToggle,
  pickerRef,
}: {
  config: QualityProfilesConfig<TProfile, TQuality, TRequest>;
  pickerRef: RefObject<HTMLDivElement | null>;
  qualities: TQuality[];
  onToggle: (quality: TQuality) => void;
}) {
  const { t } = useTranslation();
  const grid = config.grid;
  if (grid === undefined) {
    return null;
  }
  return (
    <div
      ref={pickerRef}
      className="grid gap-1.5"
      style={{
        gridTemplateColumns: `auto repeat(${grid.columns.length}, minmax(0, 1fr))`,
      }}
    >
      <span aria-hidden="true" />
      {grid.columns.map((column) => (
        <span key={column.key} className="pb-1 text-center text-[13px] text-ink-soft">
          {column.label}
        </span>
      ))}
      {grid.rows.map((row) => (
        <Fragment key={row}>
          <span className="self-center pr-2 text-right text-[13px] font-medium text-ink-soft">
            {row}
          </span>
          {grid.columns.map((column) => {
            const quality = grid.qualityAt(row, column.key);
            const rank =
              quality === null
                ? -1
                : qualities.findIndex(
                      (existing) =>
                        config.qualityKey(existing) === config.qualityKey(quality),
                    );
            const label = quality === null ? '' : (config.qualityLabel(quality) ?? '');
            return (
              <button
                key={column.key}
                type="button"
                disabled={quality === null}
                aria-label={
                  rank >= 0
                    ? t('settings.tabs.qualityProfiles.gridAllowed', {
                        item: label,
                        rank: rank + 1,
                      })
                    : t('settings.tabs.qualityProfiles.gridAllow', { item: label })
                }
                className={`min-h-11 rounded-md px-1 text-sm font-semibold motion-safe:transition-colors ${
                  rank >= 0
                    ? 'bg-accent text-on-accent'
                    : 'bg-raised text-ink-soft not-disabled:hover:bg-control'
                }`}
                onClick={() => {
                  if (quality !== null) {
                    onToggle(quality);
                  }
                }}
              >
                {rank >= 0 ? rank + 1 : '+'}
              </button>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}