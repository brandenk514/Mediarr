// The mail server (#442): one row under Infrastructure, and its form in a dialog.
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  EMAIL_ENCRYPTION,
  EMAIL_FAILURE,
  EMAIL_SETTINGS_REQUEST,
  type EmailEncryption,
  type EmailSettingsDto,
  type EmailSettingsRequest,
} from '@mediarr/shared';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { SelectField, TextField } from '../../components/fields';
import { ErrorMessage, ResultMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { api, ApiError } from '../../lib/api';
import { emailFailureText, errorCode, otherErrorText } from '../../lib/error-text';
import { useDiscardGuard } from './DiscardChanges';
import { RowStatus, SettingsRow, SettingsSection } from './SettingsSection';

const QUERY_KEY = ['email-settings'];

function emailErrorText(t: TFunction, error: unknown): string {
  switch (error instanceof ApiError ? errorCode(error) : null) {
    case 'credential_required':
      return t('settings.email.needPassword');
    case 'credential_key_required':
      return t('settings.email.credentialKey');
    case 'invalid_request':
      return t('settings.email.invalid');
    default:
      return otherErrorText(t, error);
  }
}

export function EmailSettings() {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: api.emailSettings });
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const settings = query.data?.settings ?? null;

  return (
    <SettingsSection
      title={t('settings.email.title')}
      description={t('settings.email.description')}
    >
      {query.data !== undefined ? (
        <SettingsRow
          title={settings?.host ?? t('settings.email.none')}
          meta={
            settings === null
              ? t('settings.email.noneMeta')
              : t('settings.email.summary', { sender: settings.sender })
          }
          status={
            <RowStatus tone={settings === null ? 'muted' : 'good'}>
              {settings === null ? t('settings.email.off') : t('settings.email.ready')}
            </RowStatus>
          }
          actions={
            <Button
              ref={buttonRef}
              aria-label={
                settings === null
                  ? undefined
                  : t('settings.editNamed', { name: t('settings.email.title') })
              }
              onClick={() => setOpen(true)}
            >
              {settings === null ? t('settings.email.setUp') : t('settings.edit')}
            </Button>
          }
        />
      ) : query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
          {t('settings.email.error')}
        </ErrorState>
      ) : (
        <LoadingState>{t('settings.email.loading')}</LoadingState>
      )}
      {open && (
        <EmailDialog saved={settings} onClose={() => setOpen(false)} returnFocus={buttonRef} />
      )}
    </SettingsSection>
  );
}

const EXAMPLE_HOST = 'smtp.example.com';
const USUAL_PORT: Record<EmailEncryption, string> = { starttls: '587', tls: '465', none: '25' };

function EmailDialog({
  saved,
  onClose,
  returnFocus,
}: {
  saved: EmailSettingsDto | null;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [host, setHost] = useState(saved?.host ?? '');
  const [encryption, setEncryption] = useState<EmailEncryption>(saved?.encryption ?? EMAIL_ENCRYPTION.enum.starttls);
  const [port, setPort] = useState(String(saved?.port ?? USUAL_PORT.starttls));
  const [username, setUsername] = useState(saved?.username ?? '');
  const [password, setPassword] = useState('');
  const [sender, setSender] = useState(saved?.sender ?? '');
  const [maxAttachment, setMaxAttachment] = useState(String(saved?.maxAttachmentMb ?? 25));
  const [isInvalid, setIsInvalid] = useState(false);
  const dirtyRef = useRef(false);
  const guard = useDiscardGuard(() => dirtyRef.current, onClose);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    // The sender shows there too.
    void queryClient.invalidateQueries({ queryKey: ['ereaders'] });
    void queryClient.invalidateQueries({ queryKey: ['books', 'sending'] });
  };
  const save = useMutation({ mutationFn: api.setEmailSettings, onSuccess: refresh });
  const remove = useMutation({ mutationFn: api.removeEmailSettings, onSuccess: refresh });
  const test = useMutation({ mutationFn: api.testEmail });
  const isBusy = save.isPending || remove.isPending;

  /** Null, and a message, when the server would not take it. */
  function read(): EmailSettingsRequest | null {
    save.reset();
    remove.reset();
    test.reset();
    const parsed = EMAIL_SETTINGS_REQUEST.safeParse({
      host,
      port: Number(port),
      encryption,
      username: username.trim() === '' ? null : username,
      password: password === '' ? undefined : password,
      sender,
      maxAttachmentMb: Number(maxAttachment),
    });
    setIsInvalid(!parsed.success);
    return parsed.data ?? null;
  }

  function finish() {
    dirtyRef.current = false;
    onClose();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isBusy) return;
    const request = read();
    if (request !== null) save.mutate(request, { onSuccess: finish });
  }

  function handleTest() {
    if (test.isPending) return;
    const request = read();
    if (request !== null) test.mutate(request);
  }

  // Closing in the middle would drop the answer to whether it worked.
  function requestClose() {
    if (!isBusy) guard.requestClose();
  }

  const error = save.error ?? remove.error ?? test.error;
  return (
    <>
      <Dialog
        title={t('settings.email.dialogTitle')}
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
            label={t('settings.email.host')}
            value={host}
            onChange={(event) => setHost(event.target.value)}
            placeholder={EXAMPLE_HOST}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label={t('settings.email.encryption')}
              value={encryption}
              onChange={(event) => {
                const next = event.target.value as EmailEncryption;
                // Only a port that nobody typed.
                // eslint-disable-next-line security/detect-object-injection -- a typed choice
                if (port === USUAL_PORT[encryption]) setPort(USUAL_PORT[next]);
                setEncryption(next);
              }}
            >
              <option value={EMAIL_ENCRYPTION.enum.starttls}>{t('settings.email.starttls')}</option>
              <option value={EMAIL_ENCRYPTION.enum.tls}>{t('settings.email.tls')}</option>
              <option value={EMAIL_ENCRYPTION.enum.none}>{t('settings.email.unencrypted')}</option>
            </SelectField>
            <TextField
              label={t('settings.email.port')}
              inputMode="numeric"
              value={port}
              onChange={(event) => setPort(event.target.value)}
            />
          </div>
          {encryption === 'none' && (
            <p className="text-[15px] text-accent-ink">{t('settings.email.unencryptedWarning')}</p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t('settings.fields.username')}
              hint={t('settings.email.usernameHint')}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <TextField
              label={t('settings.fields.password')}
              hint={saved?.username != null ? t('settings.fields.keepStoredSecret') : undefined}
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label={t('settings.email.sender')}
              hint={t('settings.email.senderHint')}
              type="email"
              value={sender}
              onChange={(event) => setSender(event.target.value)}
              autoComplete="off"
            />
            <TextField
              label={t('settings.email.maxAttachment')}
              hint={t('settings.email.maxAttachmentHint')}
              inputMode="numeric"
              value={maxAttachment}
              onChange={(event) => setMaxAttachment(event.target.value)}
            />
          </div>
          {test.data && (
            <ResultMessage ok={test.data.ok} className="text-[15px]">
              {test.data.ok
                ? t('settings.email.testOk', { sender })
                : emailFailureText(t, test.data.reason ?? EMAIL_FAILURE.enum.failed)}
            </ResultMessage>
          )}
          {(isInvalid || error !== null) && (
            <ErrorMessage className="text-[15px]">
              {isInvalid ? t('settings.email.invalid') : emailErrorText(t, error)}
            </ErrorMessage>
          )}
          <div className="flex flex-wrap justify-end gap-2.5">
            {saved !== null && (
              <Button
                variant="destructive"
                className="mr-auto"
                aria-disabled={isBusy}
                onClick={() => {
                  if (!isBusy) remove.mutate(undefined, { onSuccess: finish });
                }}
              >
                {t('settings.email.turnOff')}
              </Button>
            )}
            <Button aria-disabled={test.isPending} onClick={handleTest}>
              {t('settings.email.test')}
            </Button>
            <Button type="submit" variant="accent" aria-disabled={isBusy}>
              {t('settings.save')}
            </Button>
          </div>
        </form>
      </Dialog>
      {guard.dialog}
    </>
  );
}
