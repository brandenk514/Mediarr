import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CompactSelect, TextField } from './fields';
import { Switch } from './Switch';
import { Tabs } from './Tabs';

/** The shared controls of the redesign (issue #583). */

describe('Switch', () => {
  it('reports its state and asks for the other one', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Switch label="Monitored" checked={false} onChange={onChange} />);
    const control = screen.getByRole('switch', { name: 'Monitored' });
    expect(control).not.toBeChecked();

    await user.click(control);
    expect(onChange).toHaveBeenLastCalledWith(true);
    // The owner of the setting decides; a failed save must not look saved.
    expect(control).not.toBeChecked();

    rerender(<Switch label="Monitored" checked onChange={onChange} />);
    expect(control).toBeChecked();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('keeps its name when the label is hidden, and does nothing when disabled', async () => {
    const onChange = vi.fn();
    render(<Switch label="Books" hideLabel checked disabled onChange={onChange} />);
    await userEvent.click(screen.getByRole('switch', { name: 'Books' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Tabs', () => {
  function Example() {
    const [tab, setTab] = useState<'episodes' | 'subtitles' | 'manage'>('episodes');
    return (
      <Tabs
        label="Sherlock Holmes"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'episodes', label: 'Episodes', content: 'All episodes' },
          { id: 'subtitles', label: 'Subtitles', content: 'All subtitles' },
          { id: 'manage', label: 'Manage', content: 'All settings' },
        ]}
      />
    );
  }

  it('moves with the arrow keys, around the ends, and shows the tab it lands on', async () => {
    const user = userEvent.setup();
    render(<Example />);
    await user.tab();
    expect(screen.getByRole('tab', { name: 'Episodes' })).toHaveFocus();

    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Manage' })).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: 'Manage' })).toHaveTextContent('All settings');

    await user.keyboard('{Home}{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Subtitles', selected: true })).toHaveFocus();
  });

  it.each(['altKey', 'ctrlKey', 'metaKey', 'shiftKey'])(
    'leaves an arrow key with %s to the browser',
    (modifier) => {
      render(<Example />);
      const tab = screen.getByRole('tab', { name: 'Episodes' });
      // fireEvent returns false when the default action was prevented.
      expect(fireEvent.keyDown(tab, { key: 'ArrowLeft', [modifier]: true })).toBe(true);
      expect(tab).toHaveAttribute('aria-selected', 'true');
    },
  );
});

describe('fields', () => {
  it('ties the hint and the error to the field', () => {
    render(<TextField label="Address" hint="Starts with http." error="Enter an address." />);
    const field = screen.getByRole('textbox', { name: 'Address' });
    expect(field).toHaveAccessibleDescription('Starts with http. Enter an address.');
    expect(field).toBeInvalid();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an address.');
  });

  it('names a compact select whose label is hidden', () => {
    render(
      <CompactSelect label="Quality profile">
        <option>Any</option>
      </CompactSelect>,
    );
    expect(screen.getByRole('combobox', { name: 'Quality profile' })).toHaveValue('Any');
  });
});
