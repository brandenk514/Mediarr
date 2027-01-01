// E-readers that take books by email (#442): each user's own, in their account,
// and those that admins share, in the Books tab.
import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  EREADER_REQUEST,
  isKindleAddress,
  type EreaderDto,
  type EreaderRequest,
  type SharedEreaderDto,
  type SharedEreaderRequest,
} from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton';
import { Dialog } from '../../components/Dialog';
import { SelectField, TextField } from '../../components/fields';
import { ErrorMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { api, ApiError } from '../../lib/api';
import { errorCode, otherErrorText } from '../../lib/error-text';
import { useDiscardGuard } from './DiscardChanges';
import { useSettingsFocus } from './settings-focus';
import { SettingsRow, SettingsSection } from './SettingsSection';

const BOOKS = 'books';
const EVERYONE = 'everyone';
const CHOSEN = 'chosen';
const OWN_KEY = ['ereaders', 'own'];
const SHARED_KEY = ['ereaders', 'shared'];

function ereaderErrorText(t: TFunction, error: unknown): string {
  switch (error instanceof ApiError ? errorCode(error) : null) {
    case 'ereader_limit_reached':
      return t('settings.ereaders.limit');
    case 'invalid_request':
      return t('settings.ereaders.invalid');
    case 'not_found':
      return t('errors.gone');
    default:
      return otherErrorText(t, error);
  }
}

function useRefreshEreaders() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['ereaders'] });
    void queryClient.invalidateQueries({ queryKey: ['books', 'sending'] });
  };
}

/** Left out while books are hidden (#166). */
export function OwnEreaders() {
  const { t } = useTranslation();
  const visibility = useQuery({ queryKey: ['module-visibility'], queryFn: api.moduleVisibility });
  const isShown = visibility.data !== undefined && !visibility.data.hidden.includes(BOOKS);
  const query = useQuery({ queryKey: OWN_KEY, queryFn: api.ereaders, enabled: isShown });
  if (!isShown) return null;
  const sender = query.data?.sender ?? null;
  return (
    <EreaderSection
      title={t('settings.ereaders.ownTitle')}
      description={
        <>
          <p>{t('settings.ereaders.ownDescription')}</p>
          {query.data?.sender === null && (
            <p className="mt-1 text-accent-ink">{t('settings.ereaders.noEmail')}</p>
          )}
        </>
      }
      query={query}
      ereaders={query.data?.ereaders}
      meta={({ address }) => (
        <>
          {address}
          {sender !== null && isKindleAddress(address) && (
            <span className="block">{t('settings.ereaders.kindle', { sender })}</span>
          )}
        </>
      )}
      remove={api.deleteEreader}
      renderDialog={(props) => <OwnDialog {...props} />}
    />
  );
}

export function SharedEreaders() {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: SHARED_KEY, queryFn: api.sharedEreaders });
  return (
    <EreaderSection
      title={t('settings.ereaders.sharedTitle')}
      description={t('settings.ereaders.sharedDescription')}
      query={query}
      ereaders={query.data}
      meta={({ address, everyone, userIds }) => (
        <>
          {address}
          <span className="block">
            {everyone
              ? t('settings.ereaders.everyone')
              : userIds.length === 0
                ? t('settings.ereaders.nobody')
                : t('settings.ereaders.userCount', { count: userIds.length })}
          </span>
        </>
      )}
      remove={api.deleteSharedEreader}
      renderDialog={(props) => <SharedDialog {...props} />}
    />
  );
}

interface DialogProps<Ereader> {
  /** Null for a new one. */
  initial: Ereader | null;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}

function EreaderSection<Ereader extends EreaderDto>({
  title,
  description,
  query,
  ereaders,
  meta,
  remove,
  renderDialog,
}: {
  title: string;
  description: ReactNode;
  query: { isError: boolean; isFetching: boolean; refetch: () => unknown };
  ereaders: Ereader[] | undefined;
  meta: (ereader: Ereader) => ReactNode;
  remove: (id: string) => Promise<void>;
  renderDialog: (props: DialogProps<Ereader>) => ReactNode;
}) {
  const { t } = useTranslation();
  const refresh = useRefreshEreaders();
  const removal = useMutation({ mutationFn: remove, onSettled: refresh });
  const [open, setOpen] = useState<{ ereader: Ereader | null } | null>(null);
  // `editButtonRef` is the button of the row that opened the dialog.
  const { addButtonRef, editButtonRef, returnFocus } = useSettingsFocus();

  function show(ereader: Ereader | null, button: HTMLButtonElement | null) {
    removal.reset();
    editButtonRef.current = button;
    setOpen({ ereader });
  }

  return (
    <SettingsSection
      title={title}
      description={description}
      action={
        <Button ref={addButtonRef} onClick={() => show(null, null)}>
          {t('settings.ereaders.add')}
        </Button>
      }
    >
      {ereaders === undefined ? (
        query.isError ? (
          <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
            {t('settings.ereaders.error')}
          </ErrorState>
        ) : (
          <LoadingState>{t('settings.ereaders.loading')}</LoadingState>
        )
      ) : ereaders.length === 0 ? (
        <p className="text-[15px] text-ink-muted">{t('settings.ereaders.empty')}</p>
      ) : (
        <div>
          {ereaders.map((ereader) => (
            <SettingsRow
              key={ereader.id}
              title={<span className="wrap-anywhere">{ereader.name}</span>}
              meta={<div className="wrap-anywhere">{meta(ereader)}</div>}
              actions={
                <>
                  <Button
                    aria-label={t('settings.editNamed', { name: ereader.name })}
                    onClick={(event) => show(ereader, event.currentTarget)}
                  >
                    {t('settings.edit')}
                  </Button>
                  <ConfirmDeleteButton
                    itemName={ereader.name}
                    consequence={t('settings.ereaders.deleteConsequence')}
                    disabled={removal.isPending}
                    onConfirm={() => removal.mutate(ereader.id)}
                  />
                </>
              }
            />
          ))}
        </div>
      )}
      {removal.isError && <ErrorMessage>{ereaderErrorText(t, removal.error)}</ErrorMessage>}
      {open !== null &&
        renderDialog({ initial: open.ereader, onClose: () => setOpen(null), returnFocus })}
    </SettingsSection>
  );
}

function OwnDialog({ initial, ...props }: DialogProps<EreaderDto>) {
  return (
    <EreaderDialog
      {...props}
      initial={initial}
      save={(request) =>
        initial === null ? api.addEreader(request) : api.editEreader(initial.id, request)
      }
    />
  );
}

function SharedDialog({ initial, ...props }: DialogProps<SharedEreaderDto>) {
  const { t } = useTranslation();
  const users = useQuery({ queryKey: ['users'], queryFn: api.users });
  const [everyone, setEveryone] = useState(initial?.everyone ?? true);
  const [userIds, setUserIds] = useState(initial?.userIds ?? []);
  return (
    <EreaderDialog
      {...props}
      initial={initial}
      save={(request) => {
        const shared: SharedEreaderRequest = { ...request, everyone, userIds };
        return initial === null
          ? api.addSharedEreader(shared)
          : api.editSharedEreader(initial.id, shared);
      }}
    >
      <SelectField
        label={t('settings.ereaders.who')}
        value={everyone ? EVERYONE : CHOSEN}
        onChange={(event) => setEveryone(event.target.value === EVERYONE)}
      >
        <option value={EVERYONE}>{t('settings.ereaders.everyone')}</option>
        <option value={CHOSEN}>{t('settings.ereaders.chosen')}</option>
      </SelectField>
      {!everyone && (
        <fieldset>
          <legend className="text-[15px] font-medium text-ink-soft">
            {t('settings.ereaders.users')}
          </legend>
          {users.isError && <ErrorMessage>{otherErrorText(t, users.error)}</ErrorMessage>}
          <ul className="max-h-64 overflow-y-auto">
            {users.data?.map(({ id, username }) => (
              <li key={id}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base text-ink">
                  <input
                    type="checkbox"
                    checked={userIds.includes(id)}
                    onChange={({ target }) =>
                      setUserIds(
                        target.checked
                          ? [...userIds, id]
                          : userIds.filter((other) => other !== id),
                      )
                    }
                    className="size-5 shrink-0 rounded border-line-control bg-field accent-accent"
                  />
                  <span className="min-w-0 wrap-anywhere">{username}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </EreaderDialog>
  );
}

function EreaderDialog({
  initial,
  save,
  onClose,
  returnFocus,
  children,
}: DialogProps<EreaderDto> & {
  save: (request: EreaderRequest) => Promise<unknown>;
  /** More fields. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const refresh = useRefreshEreaders();
  const [name, setName] = useState(initial?.name ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [isInvalid, setIsInvalid] = useState(false);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);
  const saving = useMutation({ mutationFn: save, onSuccess: refresh });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.isPending) return;
    const parsed = EREADER_REQUEST.safeParse({ name, address });
    setIsInvalid(!parsed.success);
    saving.reset();
    if (!parsed.success) return;
    saving.mutate(parsed.data, {
      onSuccess: () => {
        dirtyRef.current = false;
        onClose();
      },
    });
  }

  // Closing in the middle would drop the answer to whether it worked.
  function requestClose() {
    if (!saving.isPending) guard.requestClose();
  }

  return (
    <>
      <Dialog
        title={
          initial === null
            ? t('settings.ereaders.addTitle')
            : t('settings.ereaders.editTitle', { name: initial.name })
        }
        onClose={requestClose}
        returnFocus={returnFocus}
      >
        <form
          noValidate
          onSubmit={handleSubmit}
          onInput={() => {
            dirtyRef.current = true;
          }}
          className="space-y-4"
        >
          <TextField
            label={t('settings.fields.name')}
            hint={t('settings.ereaders.nameHint')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            autoComplete="off"
          />
          <TextField
            label={t('settings.ereaders.address')}
            hint={t('settings.ereaders.addressHint')}
            type="email"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            autoComplete="off"
          />
          {children}
          {(isInvalid || saving.isError) && (
            <ErrorMessage className="text-[15px]">
              {isInvalid ? t('settings.ereaders.invalid') : ereaderErrorText(t, saving.error)}
            </ErrorMessage>
          )}
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={requestClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="accent" aria-disabled={saving.isPending}>
              {t('settings.save')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}
