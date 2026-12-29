import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { MediaKind } from '../lib/titles';
import { PosterTile } from './PosterTile';

function renderTile(artwork: string | null, poster: string | null) {
  const { container } = render(
    <MemoryRouter>
      <PosterTile
        kind="movie"
        shape="wide"
        title="Metropolis"
        artwork={artwork}
        poster={poster}
        to="/"
      />
    </MemoryRouter>,
  );
  return () => [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'));
}

describe('PosterTile artwork (issue #587)', () => {
  it('shows only the wide artwork when there is any', () => {
    expect(renderTile('/wide.jpg', '/poster.jpg')()).toEqual(['/wide.jpg']);
  });

  it('shows the poster, over a blurred copy, when there is no wide artwork', () => {
    expect(renderTile(null, '/poster.jpg')()).toEqual(['/poster.jpg', '/poster.jpg']);
  });

  it('falls back to the poster when the wide artwork does not load', () => {
    const images = renderTile('/gone.jpg', '/poster.jpg');
    fireEvent.error(document.querySelector('img')!);
    expect(images()).toEqual(['/poster.jpg', '/poster.jpg']);
  });

  it('shows the initial when there is no picture at all', () => {
    expect(renderTile(null, null)()).toEqual([]);
    expect(document.body).toHaveTextContent('MMetropolis');
  });
});

describe('PosterTile media type (issue #667)', () => {
  function renderKind(kind: MediaKind, shape: 'square' | 'round' = 'square') {
    render(
      <MemoryRouter>
        <PosterTile kind={kind} shape={shape} title="Holmes" artwork={null} to="/" />
      </MemoryRouter>,
    );
    return screen.getByRole('link');
  }

  it.each([
    ['series', 'Series'],
    ['movie', 'Movie'],
    ['album', 'Album'],
    ['book', 'Book'],
    ['audiobook', 'Audiobook'],
    ['podcast', 'Podcast'],
  ] as const)('shows an icon for %s, with its name as a tooltip and in the link', (kind, name) => {
    const link = renderKind(kind);
    expect(screen.getByTitle(name).querySelector('svg')).not.toBeNull();
    expect(link).toHaveAccessibleName(`Holmes ${name}`);
  });

  it.each(['artist', 'author'] as const)('has no icon on the picture of an %s', (kind) => {
    const link = renderKind(kind, 'round');
    expect(link.querySelector('svg')).toBeNull();
    expect(link).toHaveAccessibleName('Holmes');
  });
});
