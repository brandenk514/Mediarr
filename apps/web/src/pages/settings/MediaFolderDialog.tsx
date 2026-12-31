// Adding and editing a media folder (#645, docs/design/settings-add-folder.webp).
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ROOT_FOLDER_MODULE, type RootFolderDto, type RootFolderModule } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { SelectField, TextField } from '../../components/fields';
import { ErrorMessage, ResultMessage } from '../../components/Message';
import { api } from '../../lib/api';
import {
  folderErrorText,
  folderStateText,
  isOutOfReach,
  refreshMediaFolders,
} from '../../lib/library-scans';
import { SHOWN_MODULES } from '../../lib/media-types';
import { moduleLabel } from '../../lib/module-label';
import { useDiscardGuard } from './DiscardChanges';

export function MediaFolderDialog({
  initial,
  onClose,
  returnFocus,
}: {
  /** Null for a new one. */
  initial: RootFolderDto | null;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [moduleId, setModuleId] = useState<RootFolderModule>(initial?.moduleId ?? ROOT_FOLDER_MODULE.enum.tv);
  const [path, setPath] = useState(initial?.path ?? '');
  // A folder that already has another type keeps it.
  const types = ROOT_FOLDER_MODULE.options.filter(
    (module) => SHOWN_MODULES.includes(module) || module === initial?.moduleId,
  );
  const isDirty = useRef(false);
  const guard = useDiscardGuard(() => isDirty.current, onClose);

  const check = useMutation({
    mutationFn: () =>
      api.checkFolderPath({ path, ...(initial === null ? {} : { rootFolderId: initial.id }) }),
  });
  const save = useMutation({
    mutationFn: () =>
      initial === null
        ? api.createRootFolder({ moduleId, path })
        : api.updateRootFolder(initial.id, { moduleId, path }),
    // Not on mutate(): the list has to follow whatever becomes of the dialog.
    onSuccess: () => void refreshMediaFolders(queryClient),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteRootFolder(id),
    onSuccess: () => void refreshMediaFolders(queryClient),
  });
  const isBusy = save.isPending || remove.isPending;
  // Checking clears what the others said, which must not happen before they are done.
  const canCheck = !isBusy && !check.isPending && path.trim() !== '';
  const failure = save.error ?? remove.error ?? check.error;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isBusy) return;
    check.reset();
    remove.reset();
    save.mutate(undefined, { onSuccess: onClose });
  }

  // While it saves, closing would drop how that went.
  function requestClose() {
    if (!isBusy) guard.requestClose();
  }

  return (
    <>
      <Dialog
        title={
          initial === null
            ? t('settings.infrastructure.folders.add')
            : t('settings.infrastructure.folders.editTitle')
        }
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form
          onSubmit={handleSubmit}
          onInput={() => {
            isDirty.current = true;
          }}
          className="space-y-4"
        >
          <SelectField
            label={t('settings.infrastructure.folders.module')}
            value={moduleId}
            onChange={(event) => setModuleId(event.target.value as RootFolderModule)}
          >
            {types.map((module) => (
              <option key={module} value={module}>
                {moduleLabel(t, module)}
              </option>
            ))}
          </SelectField>
          <TextField
            label={t('settings.fields.path')}
            hint={t('settings.infrastructure.folders.pathHint')}
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
              // What was said about the path before no longer holds.
              check.reset();
            }}
            required
            placeholder="/media/tv"
            autoCapitalize="none"
            spellCheck={false}
          />
          {failure !== null ? (
            <ErrorMessage className="text-[15px]">{folderErrorText(t, failure)}</ErrorMessage>
          ) : (
            check.data !== undefined && (
              <ResultMessage
                ok={!isOutOfReach(check.data) && check.data.state !== 'unknown'}
                className="text-[15px]"
              >
                {folderStateText(t, check.data.state) ??
                  t('settings.infrastructure.folders.state.fine')}
              </ResultMessage>
            )
          )}
          <div className="flex flex-wrap gap-2.5">
            <Button type="submit" variant="accent" disabled={isBusy}>
              {initial === null ? t('settings.infrastructure.folders.add') : t('settings.save')}
            </Button>
            <Button
              aria-disabled={!canCheck}
              onClick={() => {
                if (!canCheck) return;
                save.reset();
                remove.reset();
                check.mutate();
              }}
            >
              {t('settings.infrastructure.folders.check')}
            </Button>
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            {initial !== null && (
              <span className="sm:ml-auto">
                <ConfirmDeleteButton
                  itemName={initial.path}
                  consequence={t('settings.infrastructure.folders.deleteConsequence')}
                  disabled={isBusy}
                  onConfirm={() => {
                    save.reset();
                    check.reset();
                    remove.mutate(initial.id, { onSuccess: onClose });
                  }}
                />
              </span>
            )}
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}
