import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { PosterTile } from './PosterTile';
import { TileRow } from './TileRow';

/** jsdom has no layout: a list 500 px wide, with the given width of tiles in it. */
function renderRow(contentWidth: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(contentWidth);
  render(
    <MemoryRouter>
      <TileRow title="Books" shape="book">
        {['Dracula', 'Moby-Dick', 'Frankenstein'].map((title) => (
          <PosterTile key={title} kind="book" shape="book" title={title} artwork={null} to={`/${title}`} />
        ))}
      </TileRow>
    </MemoryRouter>,
  );
  const list = within(screen.getByRole('region', { name: 'Books' })).getByRole('list');
  const scrollBy = vi.fn();
  list.scrollBy = scrollBy;
  return { user: userEvent.setup(), list, scrollBy };
}

const back = () => screen.getByRole('button', { name: 'Scroll back in Books' });
const forward = () => screen.getByRole('button', { name: 'Scroll forward in Books' });

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('TileRow (issue #583)', () => {
  it('scrolls most of a screen each way, and not past the ends', async () => {
    const { user, list, scrollBy } = renderRow(1200);
    expect(back()).toHaveAttribute('aria-disabled', 'true');
    await user.click(back());
    expect(scrollBy).not.toHaveBeenCalled();
    await user.click(forward());
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 400 });

    list.scrollLeft = 700;
    fireEvent.scroll(list);
    expect(forward()).toHaveAttribute('aria-disabled', 'true');
    // Still a button with the focus, so the keyboard doesn't lose its place.
    expect(forward()).toHaveFocus();
    await user.click(back());
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -400 });
  });

  it('has no buttons when everything fits', () => {
    renderRow(500);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reaches every tile with Tab, also the ones out of view', async () => {
    const { user } = renderRow(500);
    for (const name of ['Dracula', 'Moby-Dick', 'Frankenstein']) {
      await user.tab();
      expect(screen.getByRole('link', { name: `${name} Book` })).toHaveFocus();
    }
  });
});

describe('PosterTile', () => {
  it('says its state and progress in words', () => {
    render(
      <MemoryRouter>
        <PosterTile
          kind="movie"
          shape="wide"
          title="The General"
          artwork={null}
          to="/movies/1"
          caption="About 10 min left"
          dimmed
          progress={{ percent: 81.6, of: 'downloaded' }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link')).toHaveAccessibleName(
      'The General Movie About 10 min left 82% downloaded',
    );
  });
});
