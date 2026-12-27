// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MonitoredSwitch, QualityProfileSelect } from './ManagementControls';

afterEach(cleanup);

function show(ui: ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

/** A save that stays in flight until the test settles it. */
function pendingSave() {
  const settle: { resolve: () => void; reject: (error: Error) => void } = {
    resolve: () => {},
    reject: () => {},
  };
  const save = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        settle.resolve = resolve;
        settle.reject = reject;
      }),
  );
  return { save, settle };
}

it('disables the monitored toggle while its save is in flight', async () => {
  const { save, settle } = pendingSave();
  const onSaved = vi.fn();
  show(<MonitoredSwitch monitored save={save} onSaved={onSaved} onError={() => {}} />);
  const button = screen.getByRole<HTMLButtonElement>('switch', { name: 'Monitored' });

  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(true));
  // Shows where it is going, not where it was.
  expect(button.getAttribute('aria-checked')).toBe('false');
  expect(onSaved).not.toHaveBeenCalled();

  settle.resolve();
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it('disables the profile picker while its save is in flight, and reports a failure', async () => {
  const { save, settle } = pendingSave();
  const onError = vi.fn();
  show(
    <QualityProfileSelect
      profileId={null}
      queryKey="profiles"
      load={async () => [{ id: 'p1', name: 'HD' }]}
      save={save}
      onSaved={() => {}}
      onError={onError}
    />,
  );
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Quality profile' });
  await screen.findByRole('option', { name: 'HD' });

  fireEvent.change(select, { target: { value: 'p1' } });
  await waitFor(() => expect(select.disabled).toBe(true));
  // Clears the page's previous error before anything else happens.
  expect(onError.mock.calls.map(([error]) => error)).toEqual([null]);

  const failure = new Error('nope');
  settle.reject(failure);
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(onError.mock.calls.at(-1)?.[0]).toBe(failure);
});
