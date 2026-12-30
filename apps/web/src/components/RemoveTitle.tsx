import { useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { refreshLibraryStatus } from '../lib/discover';
import { removeErrorText } from '../lib/error-text';
import { useClosePopUp } from '../lib/pop-up';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { ErrorMessage } from './Message';

/**
 * Takes a title out of the library, after a question (#521). The server
 * refuses while the title has files or a running download; the question then
 * says so. Closes the title's pop-up when it is done.
 */
export function RemoveTitleButton({
  module,
  id,
  name,
  remove,
}: {
  module: 'movies' | 'tv';
  id: string;
  name: string;
  remove: (id: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const closePopUp = useClosePopUp();
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const noteId = useId();

  const removal = useMutation({
    mutationFn: () => remove(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['home'] });
      void queryClient.invalidateQueries({ queryKey: ['calendar'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      void refreshLibraryStatus(queryClient);
      void queryClient.invalidateQueries({
        queryKey: [module],
        predicate: ({ queryKey }) => !queryKey.includes(id),
      });
      // Until the pop-up has closed, loading the title again would find
      // nothing and show "not found". What is stored of it only gets stale.
      void queryClient.invalidateQueries({ queryKey: [module], refetchType: 'none' });
    },
  });
  // Handed to mutate(), whose callbacks are dropped once this is off the page:
  // somebody who went back meanwhile must not be taken back a second time.
  const close = () => {
    setIsOpen(false);
    closePopUp();
  };
  // Too late to cancel once it is removing, and a refusal is shown here.
  const cancel = () => {
    if (!removal.isPending) setIsOpen(false);
  };

  return (
    <>
      <Button
        ref={buttonRef}
        variant="destructive"
        onClick={() => {
          removal.reset();
          setIsOpen(true);
        }}
      >
        {t('manage.remove.button')}
      </Button>
      {isOpen && (
        <Dialog
          role="alertdialog"
          title={t('manage.remove.question', { name })}
          aria-describedby={noteId}
          returnFocus={buttonRef}
          closeOnOutsideClick
          onClose={cancel}
        >
          <p id={noteId} className="text-base text-ink-soft">
            {t('manage.remove.note')}
          </p>
          {removal.isError && (
            <ErrorMessage className="text-base">{removeErrorText(t, removal.error)}</ErrorMessage>
          )}
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button aria-disabled={removal.isPending} onClick={cancel}>
              {t('manage.remove.cancel')}
            </Button>
            <Button
              variant="destructive"
              aria-disabled={removal.isPending}
              onClick={removal.isPending ? undefined : () => removal.mutate(undefined, { onSuccess: close })}
            >
              {t('manage.remove.confirm')}
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
