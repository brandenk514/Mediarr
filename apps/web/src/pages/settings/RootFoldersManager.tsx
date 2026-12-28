// Root-folder mapping (M2 issue #22) — moved from the old monolithic
// Settings.tsx into the Infrastructure tab (issue #206), redesigned by
// #598: one hairline row per module with its folders nested inside, and the
// form in a dialog with an unsaved-changes guard.
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { SelectField, TextField } from '../../components/fields';
import { ROOT_FOLDER_MODULE } from '@mediarr/shared';
import type { RootFolderDto, RootFolderModule, RootFolderRequest } from '@mediarr/shared';
import { MODULE_LABEL, rootFolderErrorText, rootFolderStateText } from './helpers';
import { ErrorMessage } from '../../components/Message';
import { RowStatus, SettingsRow, SettingsSection } from './SettingsSection';
import { useDiscardGuard } from './DiscardChanges';
import { useSettingsFocus } from './settings-focus';

export function RootFoldersManager() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const queryClient = useQueryClient();
  const rootFolders = useQuery({
    queryKey: ['root-folders'],
    queryFn: api.rootFolders,
    enabled: isAdmin,
  });
  // Shares the libraries cache with LibrariesManager; only used to surface
  // modules that have synced libraries but no root folder yet.
  const libraries = useQuery({
    queryKey: ['libraries'],
    queryFn: api.libraries,
    enabled: isAdmin,
  });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<RootFolderDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { addButtonRef, editButtonRef, returnFocus } = useSettingsFocus();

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
    <SettingsSection
      title={t('settings.infrastructure.rootFolders.title')}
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
            {t('settings.infrastructure.rootFolders.add')}
          </Button>
        ) : undefined
      }
    >
      {!isAdmin ? (
        <p className="text-sm text-ink-muted">
          {t('settings.infrastructure.rootFolders.adminOnly')}
        </p>
      ) : (
        <>
          {rootFolders.isError && (
            <ErrorMessage>{rootFolderErrorText(rootFolders.error)}</ErrorMessage>
          )}

          {unmappedModules.length > 0 && (
            <div
              className="rounded-lg bg-problem-surface px-5 py-4 text-sm text-problem"
              role="alert"
            >
              {unmappedModules.length === 1
                ? t('settings.infrastructure.rootFolders.unmappedOne', {
                    module:
                      // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the ROOT_FOLDER_MODULE enum, not user input
                      MODULE_LABEL[unmappedModules[0] ?? ''] ?? unmappedModules[0],
                  })
                : t('settings.infrastructure.rootFolders.unmappedMany', {
                    count: unmappedModules.length,
                  })}{' '}
              {t('settings.infrastructure.rootFolders.unmappedNote')}
            </div>
          )}

          {folders.length === 0 && !showForm && editing === null && (
            <p className="text-sm text-ink-muted">
              {t('settings.infrastructure.rootFolders.empty')}
            </p>
          )}

          <div>
            {ROOT_FOLDER_MODULE.options.map((moduleId) => {
              const moduleFolders = folders.filter((folder) => folder.moduleId === moduleId);
              const libraryCount = libraryCountByModule.get(moduleId) ?? 0;
              if (moduleFolders.length === 0 && libraryCount === 0) {
                return null;
              }
              return (
                <SettingsRow
                  key={moduleId}
                  title={
                    // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the ROOT_FOLDER_MODULE enum, not user input
                    MODULE_LABEL[moduleId] ?? moduleId
                  }
                  meta={
                    libraryCount === 0
                      ? t('settings.infrastructure.rootFolders.noLibraries')
                      : t('settings.infrastructure.rootFolders.syncedLibraries', {
                          count: libraryCount,
                        })
                  }
                >
                  {moduleFolders.length === 0 ? (
                    <p className="mt-2 text-sm text-problem">
                      {t('settings.infrastructure.rootFolders.noRootFolder')}
                    </p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {moduleFolders.map((folder) => (
                        <div
                          key={folder.id}
                          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-md bg-raised px-4 py-3"
                        >
                          <div className="min-w-0 flex-1 basis-56">
                            <code className="block truncate text-sm text-ink">
                              {folder.path}
                            </code>
                            <RootFolderState state={folder.state} />
                          </div>
                          <RowStatus
                            tone={
                              folder.state === 'writable'
                                ? 'good'
                                : folder.state === 'unknown'
                                  ? 'muted'
                                  : 'problem'
                            }
                          >
                            {folder.state === 'writable'
                              ? t('settings.infrastructure.rootFolders.writable')
                              : folder.state === 'unknown'
                                ? t('settings.infrastructure.rootFolders.notChecked')
                                : t('settings.infrastructure.rootFolders.problem')}
                          </RowStatus>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              ref={folder.id === editing?.id ? editButtonRef : undefined}
                              onClick={() => {
                                setActionError(null);
                                setShowForm(false);
                                setEditing(folder);
                              }}
                            >
                              {t('settings.edit')}
                            </Button>
                            <ConfirmDeleteButton
                              itemName={folder.path}
                              consequence={t(
                                'settings.infrastructure.rootFolders.deleteConsequence',
                              )}
                              disabled={deleteMutation.isPending}
                              onConfirm={() => {
                                setActionError(null);
                                deleteMutation.mutate(folder.id, {
                                  onSuccess: () =>
                                    queryClient.invalidateQueries({
                                      queryKey: ['root-folders'],
                                    }),
                                  onError: (error) =>
                                    setActionError(rootFolderErrorText(error)),
                                });
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </SettingsRow>
              );
            })}
          </div>
        </>
      )}

      {actionError && <ErrorMessage>{actionError}</ErrorMessage>}

      {(showForm || editing !== null) && isAdmin && (
        <RootFolderDialog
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

/** The folder's state as a second line: null when nothing is wrong. */
function RootFolderState({ state }: { state: RootFolderDto['state'] }) {
  const text = rootFolderStateText(state);
  if (text === null || state === 'unknown') return null;
  return <p className="mt-1 text-sm text-problem">{text}</p>;
}

function RootFolderDialog({
  initial,
  onSaved,
  onClose,
  returnFocus,
}: {
  initial: RootFolderDto | null;
  onSaved: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [moduleId, setModuleId] = useState<RootFolderModule>(initial?.moduleId ?? 'tv');
  const [path, setPath] = useState(initial?.path ?? '');
  const [error, setError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const saveMutation = useMutation({
    mutationKey: ['save-root-folder'],
    mutationFn: (body: RootFolderRequest) =>
      initial ? api.updateRootFolder(initial.id, body) : api.createRootFolder(body),
    // The refresh lives here, not on mutate(): discarding the dialog while a
    // save is in flight unmounts the form with its mutate() callbacks, and the
    // list would keep the stale rows until a reload.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['root-folders'] });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ moduleId, path }, {
      onSuccess: () => {
        dirtyRef.current = false;
        onSaved();
      },
      onError: (err) => setError(rootFolderErrorText(err)),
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
            ? t('settings.infrastructure.rootFolders.editTitle')
            : t('settings.infrastructure.rootFolders.addTitle')
        }
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form onSubmit={handleSubmit} className="space-y-4" onInput={() => { dirtyRef.current = true; }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label={t('settings.infrastructure.rootFolders.module')}
              value={moduleId}
              onChange={(event) => setModuleId(event.target.value as RootFolderModule)}
            >
              {ROOT_FOLDER_MODULE.options.map((option) => (
                <option key={option} value={option}>
                  {
                    // eslint-disable-next-line security/detect-object-injection -- option comes from the ROOT_FOLDER_MODULE enum, not user input
                    MODULE_LABEL[option] ?? option
                  }
                </option>
              ))}
            </SelectField>
            <TextField
              label={t('settings.fields.path')}
              value={path}
              onChange={(event) => setPath(event.target.value)}
              required
              placeholder="/media/tv"
            />
          </div>

          {error && <ErrorMessage>{error}</ErrorMessage>}

          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="accent" disabled={saveMutation.isPending}>
              {t('settings.save')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}