import {
  use,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../lib/api';
import { errorCode } from '../lib/error-text';
import { giveFocusBack, ToastContext, type NewToast, type Toast } from '../lib/toast';
import { IconButton } from './Button';
import { CloseIcon } from './icons';

/** It stays while the pointer or the focus is on it. Undo works for an hour. */
const SHOWN_MS = 10_000;

/** Holds the one message there is; a new one replaces it. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const [outlets, setOutlets] = useState<readonly string[]>([]);
  const lastId = useRef(0);
  const show = useCallback((next: NewToast, after?: number) => {
    if (after !== undefined && after !== lastId.current) return;
    lastId.current += 1;
    setToast({ ...next, id: lastId.current });
  }, []);
  const dismiss = useCallback(() => setToast(null), []);
  const addOutlet = useCallback((id: string, isPage: boolean) => {
    // A dialog can be there before the page around it is.
    setOutlets((all) => (isPage ? [id, ...all] : [...all, id]));
    return () => setOutlets((all) => all.filter((other) => other !== id));
  }, []);
  const value = useMemo(
    () => ({ toast, show, dismiss, outlets, addOutlet }),
    [toast, show, dismiss, outlets, addOutlet],
  );
  return <ToastContext value={value}>{children}</ToastContext>;
}

function ToastBox({ toast }: { toast: Toast }) {
  const { t } = useTranslation();
  const { show, dismiss } = use(ToastContext)!;
  const { id, text, undo, returnTo } = toast;
  const boxRef = useRef<HTMLDivElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const [isPointed, setPointed] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  const [isUndoing, setUndoing] = useState(false);

  useEffect(() => {
    if (returnTo === undefined) return;
    const active = document.activeElement;
    // Not when the user has gone on to something else in the meantime.
    const isStillThere =
      active === null ||
      active === document.body ||
      (active instanceof HTMLElement && active.dataset.mark === returnTo);
    if (isStillThere) undoRef.current?.focus();
  }, [returnTo]);

  const isHeld = isPointed || hasFocus || isUndoing;
  useEffect(() => {
    if (isHeld) return;
    const timer = setTimeout(dismiss, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [isHeld, dismiss]);

  function returnFocus() {
    const box = boxRef.current;
    if (returnTo === undefined || !box?.contains(document.activeElement)) return;
    giveFocusBack(returnTo, box.closest('dialog'));
  }

  function close() {
    returnFocus();
    dismiss();
  }

  async function takeBack() {
    if (undo === undefined || isUndoing) return;
    setUndoing(true);
    try {
      await undo();
      // The tile that comes back is there after the next render.
      await new Promise((resolve) => setTimeout(resolve));
      returnFocus();
      show({ text: t('marks.undone') }, id);
    } catch (error) {
      const text = t('marks.undoFailed');
      const code = error instanceof ApiError ? errorCode(error) : null;
      const isTooLate = code === 'undo_expired' || code === 'nothing_to_undo';
      show(isTooLate ? { text } : { text, undo, returnTo }, id);
    }
  }

  return (
    <div
      ref={boxRef}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setHasFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setHasFocus(false);
      }}
      className="pointer-events-auto flex max-w-full items-center gap-3.5 rounded-lg bg-ink py-2 pr-2 pl-5 font-semibold text-canvas shadow-[0_14px_50px_rgba(0,0,0,.6)]"
    >
      {/* Screen readers hear it from the status next to this. */}
      <span aria-hidden="true" className="min-w-0 wrap-anywhere">
        {text}
      </span>
      <span className="flex shrink-0 gap-0.5">
        {undo && (
          <button
            ref={undoRef}
            type="button"
            aria-label={t('marks.undoNamed', { text })}
            aria-disabled={isUndoing}
            onClick={() => void takeBack()}
            className="min-h-11 cursor-pointer rounded-md bg-ink-soft px-3.5 text-[15px] font-bold outline-offset-0 hover:bg-ink-muted focus-visible:outline-canvas aria-disabled:opacity-60"
          >
            {t('marks.undo')}
          </button>
        )}
        <IconButton
          label={t('marks.dismiss')}
          onClick={close}
          className="text-canvas! hover:bg-ink-soft! focus-visible:outline-canvas focus-visible:-outline-offset-2"
        >
          <CloseIcon />
        </IconButton>
      </span>
    </div>
  );
}

/**
 * Where a message appears. The page has one, and so does every dialog: while
 * one is open, nothing outside it can be used or heard.
 */
export function ToastOutlet({ isPage = false }: { isPage?: boolean }) {
  const context = use(ToastContext);
  const id = useId();
  const addOutlet = context?.addOutlet;
  useEffect(() => addOutlet?.(id, isPage), [addOutlet, id, isPage]);
  if (context === null) return null;
  const toast = context.outlets.at(-1) === id ? context.toast : null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1.75rem+var(--audio-bar,0px))] z-30 flex justify-center px-4">
      {/* Always there: screen readers only announce changes to a status they know. */}
      <p role="status" className="sr-only">
        {toast?.text}
      </p>
      {toast && <ToastBox key={toast.id} toast={toast} />}
    </div>
  );
}
