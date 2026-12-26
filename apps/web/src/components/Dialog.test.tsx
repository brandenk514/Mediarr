import { StrictMode, useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmDeleteButton } from './ConfirmDeleteButton';
import { Dialog } from './Dialog';

function Example({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)}>Add indexer</button>
      {open && (
        <Dialog
          title="New indexer"
          initialFocus={nameRef}
          onClose={() => {
            onClose?.();
            setOpen(false);
          }}
        >
          <input ref={nameRef} aria-label="Name" />
          <button disabled>Test</button>
          <button>Save</button>
        </Dialog>
      )}
    </>
  );
}

async function openExample() {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(
    <StrictMode>
      <Example onClose={onClose} />
    </StrictMode>,
  );
  await user.click(screen.getByRole('button', { name: 'Add indexer' }));
  return { user, onClose, dialog: screen.getByRole('dialog', { name: 'New indexer' }) };
}

describe('Dialog (issue #583)', () => {
  it('starts at the given control and keeps Tab inside', async () => {
    const { user } = await openExample();
    const close = screen.getByRole('button', { name: 'Close' });
    const save = screen.getByRole('button', { name: 'Save' });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();

    await user.tab();
    expect(save).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(save).toHaveFocus();
  });

  it.each([
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    [
      'the Close button',
      (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: 'Close' })),
    ],
  ])('closes with %s and returns the focus', async (_name, close) => {
    const { user, onClose } = await openExample();
    await close(user);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add indexer' })).toHaveFocus();
  });

  it('follows when the browser asks to close it, or closes it', async () => {
    const { onClose, dialog } = await openExample();
    // A file input's cancel event bubbles, and is not about the dialog.
    fireEvent(screen.getByRole('textbox'), new Event('cancel', { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores a click outside unless asked to close on it', async () => {
    const { user, onClose, dialog } = await openExample();
    await user.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on a click outside, but not on a selection that ends there', () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Metropolis" closeOnOutsideClick onClose={onClose}>
        <p>Description</p>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(screen.getByText('Description'));
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes only the one on top', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Dialog title="Edit indexer" onClose={onClose}>
        <ConfirmDeleteButton itemName="Indexer 1" consequence="Gone." onConfirm={vi.fn()} />
      </Dialog>,
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
