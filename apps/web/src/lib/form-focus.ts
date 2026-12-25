import { useEffect, useRef } from 'react';

/**
 * Keeps the keyboard focus in place while a settings form opens and closes
 * (#392): into the form's first field on open, and back to the Edit button
 * that opened it on close. The Add button is the fallback — it is where the
 * form was, and always there once the form is gone.
 *
 * `openForm` identifies the open form (null when closed), so switching Edit
 * from one row to another counts as opening. `busy` is true while a save
 * settles: the Edit buttons are disabled then and cannot take focus yet.
 */
export function useFormFocus(openForm: string | null, busy = false) {
  const formRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const lastForm = useRef<string | null>(openForm);
  const returnPending = useRef(false);

  useEffect(() => {
    if (openForm !== lastForm.current) {
      lastForm.current = openForm;
      returnPending.current = openForm === null;
      if (openForm !== null) {
        formRef.current
          ?.querySelector<HTMLElement>('input:enabled, select:enabled, textarea:enabled')
          ?.focus();
      }
    }
    if (returnPending.current && !busy) {
      returnPending.current = false;
      const target = editButton.current?.isConnected ? editButton.current : addButtonRef.current;
      editButton.current = null;
      target?.focus();
    }
  }, [openForm, busy]);

  return {
    /** On the element around the form. */
    formRef,
    /** On the button that opens an empty form. */
    addButtonRef,
    /** Call with the clicked button: Safari doesn't focus buttons on click. */
    openedFrom(button: HTMLButtonElement | null) {
      editButton.current = button;
    },
  };
}
