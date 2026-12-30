import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentWidth, editionToOpen, placeIn, readSavedPlace, savedPlace } from './book-view';

afterEach(() => vi.restoreAllMocks());

describe('contentWidth', () => {
  it('leaves out the padding, so that no line is cut off', () => {
    const element = document.createElement('div');
    element.style.padding = '0 20px';
    document.body.append(element);
    vi.spyOn(element, 'clientWidth', 'get').mockReturnValue(375);
    expect(contentWidth(element)).toBe(335);
    element.style.padding = '';
    expect(contentWidth(element)).toBe(375);
    element.remove();
  });
});

describe('a saved place', () => {
  const EDITIONS = [
    { id: 'e1', format: 'epub' },
    { id: 'e2', format: 'epub' },
    { id: 'p1', format: 'pdf' },
  ];

  it('says which edition it is in, and is still read by the view', () => {
    const saved = savedPlace('epub:v:3:120', 'e2');
    const { place, editionId } = readSavedPlace(saved);
    expect(editionId).toBe('e2');
    expect(placeIn(place, 'epub', 'v')).toEqual([3, 120]);
    expect(readSavedPlace(null)).toEqual({ place: null, editionId: null });
  });

  it.each([
    [undefined, 'epub:v:3:120@e2', 'e2'],
    ['e1', 'epub:v:3:120@e2', 'e1'],
    // Its file is gone, or an older version saved it.
    [undefined, 'pdf:v:7@gone', 'p1'],
    [undefined, 'pdf:v:7', 'p1'],
    [undefined, null, 'e1'],
    ['gone', null, undefined],
  ])('asked for %s, in %s, opens %s', (asked, saved, id) => {
    expect(editionToOpen(EDITIONS, asked, saved)?.id).toBe(id);
  });
});
