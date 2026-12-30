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

/** "The Beatles" for "Beatles, The", as some taggers and folders sort it. */
export function articleFirst(artist: string): string {
  const name = artist.trim();
  const match = /,\s{0,3}(the)$/i.exec(name);
  const rest = match === null ? '' : name.slice(0, match.index).trim();
  return match === null || rest === '' ? artist : `${match[1]} ${rest}`;
}

/** What stands between an artist and the guests of a track. */
const GUEST_SEPARATOR = /\s[([]?(?:feat|ft|featuring)(?=[.\s])|[&,]/gi;

/** No credit needs more: a tag can hold any text, of any length. */
const MAX_CREDIT_LENGTH = 500;
const MAX_LEADS = 10;

/**
 * Who a track's credit can be led by, the shortest name first: "Jay-Z" and
 * "Jay-Z feat. Rihanna" itself. A band can have the separators in its own name
 * ("Earth, Wind & Fire"), so the caller has to know the name it looks for.
 */
export function creditLeads(credit: string): string[] {
  const leads: string[] = [];
  for (const match of credit.slice(0, MAX_CREDIT_LENGTH).matchAll(GUEST_SEPARATOR)) {
    const lead = credit.slice(0, match.index).trim();
    if (lead !== '') {
      leads.push(lead);
    }
    if (leads.length === MAX_LEADS) {
      break;
    }
  }
  return [...leads, credit];
}

/** The name before "feat.", which no band has in its own; null without one. */
export function featuringArtist(credit: string): string | null {
  const match = /\s[([]?(?:feat|ft|featuring)(?=[.\s])/i.exec(credit.slice(0, MAX_CREDIT_LENGTH));
  const lead = match === null ? '' : credit.slice(0, match.index).trim();
  return lead === '' ? null : lead;
}
