import { describe, expect, it } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PosterTile } from './PosterTile';

function renderTile(artwork: string | null, poster: string | null) {
  const { container } = render(
    <MemoryRouter>
      <PosterTile shape="wide" title="Metropolis" artwork={artwork} poster={poster} to="/" />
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
