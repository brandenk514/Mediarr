import { foldTitle } from '@mediarr/shared';

/**
 * Whether two names read the same (#642): under the shared fold, so case,
 * punctuation and accents do not decide. A name made of symbols alone folds
 * to nothing — "+", "÷" and "( )" would all be one title — so two of those
 * are the same only when they are written the same.
 */
export function readsLike(a: string, b: string): boolean {
  const folded = foldTitle(a);
  return folded === '' ? a.trim() === b.trim() : folded === foldTitle(b);
}
