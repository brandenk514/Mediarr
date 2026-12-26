import { useId, useRef, useState } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';

interface ConfirmDeleteButtonProps {
  /** Human-readable name of the item being deleted (shown in the prompt). */
  itemName: string;
  /** Short sentence explaining what else is removed or affected. */
  consequence: string;
  disabled?: boolean;
  title?: string;
  onConfirm: () => void;
}

/**
 * Renders a Delete button that opens a confirmation alertdialog before
 * invoking `onConfirm`, naming the item and what else will be removed.
 */
export function ConfirmDeleteButton({
  itemName,
  consequence,
  disabled,
  title,
  onConfirm,
}: ConfirmDeleteButtonProps) {
  const [open, setOpen] = useState(false);
  const descriptionId = useId();
  const deleteButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Button
        ref={deleteButtonRef}
        variant="destructive"
        disabled={disabled}
        title={title}
        onClick={() => setOpen(true)}
      >
        Delete
      </Button>
      {open && (
        <Dialog
          role="alertdialog"
          title={`Delete “${itemName}”?`}
          aria-describedby={descriptionId}
          returnFocus={deleteButtonRef}
          closeOnOutsideClick
          onClose={() => setOpen(false)}
        >
          <p id={descriptionId} className="text-base text-ink-soft">
            {consequence}
          </p>
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              Confirm delete
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
