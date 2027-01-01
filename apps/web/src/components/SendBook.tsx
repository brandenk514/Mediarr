import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ereaderProblem, type BookSendDto, type BookSendingDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { bookSendErrorText, bookSendFailureText } from '../lib/error-text';
import { formatReleaseSize } from '../lib/media-helpers';
import { bookFormatLabel } from '../pages/book-helpers';
import { Button, buttonClass } from './Button';
import { Dialog } from './Dialog';
import { SelectField } from './fields';
import { ErrorMessage } from './Message';
import { EmptyState } from './states';

const SENDING_KEY = ['books', 'sending'];

/** "Send to e-reader" in a book's pop-up (#442); nothing while Mediarr cannot send email. */
export function SendBookButton({ bookId, name }: { bookId: string; name: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { data } = useQuery({
    queryKey: [...SENDING_KEY, bookId],
    queryFn: () => api.bookSending(bookId),
    // What is on its way ends within minutes, mostly seconds.
    refetchInterval: ({ state }) =>
      state.data?.sends.some(({ status }) => status === 'sending') ? 2000 : false,
  });
  if (data === undefined || data.sender === null || data.editions.length === 0) return null;
  return (
    <>
      <Button ref={buttonRef} onClick={() => setOpen(true)}>
        {t('book.send.button')}
      </Button>
      {open && (
        <SendDialog
          bookId={bookId}
          name={name}
          sending={{ ...data, sender: data.sender }}
          onClose={() => setOpen(false)}
          returnFocus={buttonRef}
        />
      )}
    </>
  );
}

function SendDialog({
  bookId,
  name,
  sending,
  onClose,
  returnFocus,
}: {
  bookId: string;
  name: string;
  sending: BookSendingDto & { sender: string };
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      title={t('book.send.title', { name })}
      onClose={onClose}
      closeOnOutsideClick
      returnFocus={returnFocus}
    >
      {sending.ereaders.length === 0 ? (
        <EmptyState
          action={
            <Link to="/settings/users" className={buttonClass('accent')}>
              {t('book.send.toAccount')}
            </Link>
          }
        >
          {t('book.send.noEreader')}
        </EmptyState>
      ) : (
        <SendForm bookId={bookId} sending={sending} />
      )}
      {sending.sends.length > 0 && <Sends sends={sending.sends} />}
    </Dialog>
  );
}

function SendForm({
  bookId,
  sending: { sender, maxAttachmentMb, ereaders, editions },
}: {
  bookId: string;
  sending: BookSendingDto & { sender: string };
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [ereaderId, setEreaderId] = useState<string>();
  const [editionId, setEditionId] = useState<string>();
  const send = useMutation({
    mutationFn: api.sendBook,
    // Also after an error: the e-reader or the file may be gone.
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...SENDING_KEY, bookId] }),
  });

  const ereader = ereaders.find(({ id }) => id === ereaderId) ?? ereaders[0]!;
  const problemOf = (file: (typeof editions)[number]) =>
    ereaderProblem(file, ereader, maxAttachmentMb);
  // Until the user chooses, the best file that this e-reader takes.
  const edition =
    editions.find(({ id }) => id === editionId) ??
    editions.find((file) => problemOf(file) === null) ??
    editions[0]!;
  const problem = problemOf(edition);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (send.isPending || problem !== null) return;
    send.mutate({ editionId: edition.id, ereaderId: ereader.id });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label={t('book.send.ereader')}
          value={ereader.id}
          onChange={(event) => {
            setEreaderId(event.target.value);
            send.reset();
          }}
        >
          {ereaders.map(({ id, name, shared }) => (
            <option key={id} value={id}>
              {shared ? t('book.send.sharedName', { name }) : name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t('book.send.edition')}
          value={edition.id}
          onChange={(event) => {
            setEditionId(event.target.value);
            send.reset();
          }}
        >
          {editions.map(({ id, format, size }) => (
            <option key={id} value={id}>
              {t('book.send.editionSize', {
                format: bookFormatLabel(format),
                size: formatReleaseSize(size),
              })}
            </option>
          ))}
        </SelectField>
      </div>
      {problem !== null && (
        <ErrorMessage className="text-[15px]">
          {problem === 'format_not_supported'
            ? t('book.send.failed.format', { format: bookFormatLabel(edition.format) })
            : t('book.send.failed.tooLarge')}
        </ErrorMessage>
      )}
      {send.isError && (
        <ErrorMessage className="text-[15px]">{bookSendErrorText(t, send.error)}</ErrorMessage>
      )}
      {ereader.isKindle && (
        <p className="text-[15px] text-ink-muted wrap-anywhere">
          {t('book.send.kindle', { sender })}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="accent" aria-disabled={send.isPending || problem !== null}>
          {t('book.send.submit')}
        </Button>
      </div>
    </form>
  );
}

function Sends({ sends }: { sends: BookSendDto[] }) {
  const { t, i18n } = useTranslation();
  return (
    <section className="space-y-1">
      <h3 className="text-[17px] font-semibold">{t('book.send.lately')}</h3>
      <ul aria-live="polite">
        {sends.map(({ id, ereaderName, format, status, reason, createdAt }) => (
          <li key={id} className="border-b border-line py-2.5 text-[15px] last:border-b-0">
            <div className="flex flex-wrap justify-between gap-x-4">
              <p className="min-w-0 wrap-anywhere">
                {t('book.send.sendTo', {
                  format: bookFormatLabel(format),
                  ereader: ereaderName,
                })}
              </p>
              <p className="text-ink-muted">
                {status === 'sending' && t('book.send.sending')}
                {status === 'sent' && <span className="text-good">{t('book.send.sent')}</span>}
                {status !== 'sending' && ' · '}
                {status !== 'sending' &&
                  new Date(createdAt).toLocaleString(i18n.language, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
              </p>
            </div>
            {reason !== null && <p className="text-problem">{bookSendFailureText(t, reason)}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
