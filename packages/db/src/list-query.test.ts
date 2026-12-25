import { describe, expect, it } from 'vitest';
import { escapeLikePattern } from './list-query.js';

describe('escapeLikePattern', () => {
  it('leaves plain text untouched', () => {
    expect(escapeLikePattern('severance')).toBe('severance');
    expect(escapeLikePattern('A Wizard of Earthsea')).toBe('A Wizard of Earthsea');
  });

  it('escapes the LIKE metacharacters', () => {
    expect(escapeLikePattern('50%')).toBe('50\\%');
    expect(escapeLikePattern('100_')).toBe('100\\_');
    expect(escapeLikePattern('back\\slash')).toBe('back\\\\slash');
  });

  it('escapes every metacharacter in a mixed query', () => {
    expect(escapeLikePattern('50%_off\\sale')).toBe('50\\%\\_off\\\\sale');
  });
});
