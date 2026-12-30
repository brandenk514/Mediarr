import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { useModalDialog } from '../lib/modal-dialog';
import { IconButton } from './Button';
import { CloseIcon } from './icons';
import { AudioBar } from './AudioBar';
import { ToastOutlet } from './Toast';

interface DialogProps {
  /** Its name for screen readers, and its heading unless there is a `banner`. */
  title: string;
  /** Escape, the Close button, or a click outside when `closeOnOutsideClick` is set. */
  onClose: () => void;
  children: ReactNode;
  /** `narrow` for forms and questions, `wide` for a title, which fills a phone's screen. */
  width?: 'narrow' | 'wide';
  /** Artwork across the top instead of the heading. `children` then shows the title. */
  banner?: ReactNode;
  /** Leave off for forms: a stray click would lose what was typed. */
  closeOnOutsideClick?: boolean;
  /** Gets the focus on opening; otherwise the first content control does —
   *  never the Close button, so a form lands on its first field. */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Gets the focus on closing; otherwise whatever had it before. Pass the
   * button that opens the dialog: Safari doesn't focus buttons on click.
   */
  returnFocus?: RefObject<HTMLElement | null>;
  /** An `alertdialog` interrupts with a question and has no Close button. */
  role?: 'dialog' | 'alertdialog';
  'aria-describedby'?: string;
}

/**
 * A pop-up over the page. Open for as long as it is rendered. It is a native
 * modal `<dialog>`, so the page behind it can't be clicked, focused or read,
 * and index.css stops that page from scrolling.
 */
export function Dialog({
  title,
  onClose,
  children,
  width = 'narrow',
  banner,
  closeOnOutsideClick = false,
  initialFocus,
  returnFocus,
  role = 'dialog',
  'aria-describedby': describedBy,
}: DialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const pressedOutside = useRef(false);

  const modal = useModalDialog(dialogRef, {
    onClose,
    returnFocus,
    focusOnOpen(controls) {
      // The Close button is chrome, not somewhere to start: open on the first
      // content control, so a form dialog lands on its first field. The music
      // bar is not part of the content either.
      const own = controls.filter((el) => panelRef.current?.contains(el));
      const target =
        initialFocus?.current ?? own.find((el) => el !== closeButtonRef.current) ?? own[0];
      target?.focus();
    },
  });

  const closeButton = role === 'dialog' && (
    <IconButton
      ref={closeButtonRef}
      label="Close"
      onClick={onClose}
      className={banner ? 'absolute top-4 right-4 bg-surface' : '-mr-3'}
    >
      <CloseIcon />
    </IconButton>
  );

  return (
    // The element fills the window and scrolls; the panel inside is what you see.
    <dialog
      ref={dialogRef}
      role={role}
      aria-label={banner ? title : undefined}
      aria-labelledby={banner ? undefined : titleId}
      aria-describedby={describedBy}
      className="fixed inset-0 size-full max-h-none max-w-none overflow-y-auto overscroll-contain bg-transparent pb-[var(--audio-bar,0px)] text-left text-base font-normal text-ink backdrop:bg-black/80"
      {...modal}
      onMouseDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // Selecting text and letting go outside the panel is not a click outside.
        const outside = pressedOutside.current && event.target === event.currentTarget;
        // Neither is the second half of the double click that opened it.
        if (closeOnOutsideClick && outside && event.detail < 2) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`relative mx-auto overflow-clip bg-surface shadow-[0_30px_90px_rgba(0,0,0,.7)] sm:my-14 sm:w-[calc(100%-24px)] sm:rounded-[10px] ${
          width === 'wide'
            ? // Fills the screen of a phone.
              'max-w-[960px] max-sm:min-h-full'
            : 'my-6 w-[calc(100%-24px)] max-w-[600px] rounded-[10px]'
        }`}
      >
        {banner ? (
          <>
            {/* Stays in view on the way down. */}
            <div className="sticky top-0 z-10 h-0">{closeButton}</div>
            {banner}
            <div className="px-[clamp(18px,4vw,44px)] pb-11">{children}</div>
          </>
        ) : (
          <div className="space-y-5 px-[clamp(18px,4vw,34px)] pt-6 pb-8">
            <div className="flex items-center justify-between gap-4">
              <h2
                id={titleId}
                className="min-w-0 text-[28px] leading-tight font-bold tracking-[-0.025em] wrap-anywhere"
              >
                {title}
              </h2>
              {closeButton}
            </div>
            {children}
          </div>
        )}
      </div>
      <AudioBar />
      <ToastOutlet />
    </dialog>
  );
}
