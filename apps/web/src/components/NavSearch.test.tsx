import { describe, expect, it } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NavSearch } from './NavSearch';

function Harness({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <NavSearch value={value} onChange={setValue} />
      <button type="button">Elsewhere</button>
    </>
  );
}

const toggle = () => screen.getByRole('button', { name: 'Search' });
const field = () => screen.queryByRole('textbox', { name: 'Search your library' });

describe('NavSearch', () => {
  it('is a closed magnifying glass that opens with the cursor in the field', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(field()).toBeNull();

    await user.click(toggle());
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(field()).toHaveFocus();
  });

  it('opens from the keyboard', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.tab();
    await user.keyboard('{Enter}');
    expect(field()).toHaveFocus();
  });

  it('closes when it is left empty', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(toggle());
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(field()).toBeNull();
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });

  it('closes on a second click on the magnifying glass while empty', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(toggle());
    await user.click(toggle());
    expect(field()).toBeNull();
    expect(toggle()).toHaveFocus();
  });

  it('stays open while there is text, and goes back to the field on a click', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(toggle());
    await user.keyboard('dune');
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(field()).toHaveValue('dune');
    await user.click(toggle());
    expect(field()).toHaveValue('dune');
    expect(field()).toHaveFocus();
  });

  it('is open when it starts with text, without taking the focus', () => {
    render(<Harness initial="dune" />);
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(field()).toHaveValue('dune');
    expect(field()).not.toHaveFocus();
  });

  it('clears and closes on Escape, with the focus back on the magnifying glass', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(toggle());
    await user.keyboard('dune{Escape}');
    expect(field()).toBeNull();
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(toggle()).toHaveFocus();
    await user.click(toggle());
    expect(field()).toHaveValue('');
  });

  it('clears the text with a button and keeps the field ready for more', async () => {
    const user = userEvent.setup();
    render(<Harness initial="dune" />);
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(field()).toHaveValue('');
    expect(field()).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });
});
