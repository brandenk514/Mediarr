import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { WantedModule } from '@mediarr/shared';
import { useAuth } from '../lib/auth';
import { wantedErrorText, wantedReasonText } from '../lib/error-text';
import { useGetAllWanted, useGetWanted, useWantedGets } from '../lib/wanted-gets';
import { Button, type ButtonVariant } from './Button';
import { ErrorMessage } from './Message';

/** One title that can be looked for right away. */
export interface Gettable {
  module: WantedModule;
  /** Of the episode, movie, album or book. */
  id: string;
  /** For screen readers, which hear many of these buttons. */
  name: string;
  /** Look for a better file instead of a missing one. */
  upgrade?: boolean;
}

/**
 * The button that gets a missing title or a better file, and what became of it
 * (#595). In two parts, because a list shows them in different places. Both
 * are empty for anyone but an admin.
 */
export function useGetButton(
  { module, id, name, upgrade = false }: Gettable,
  variant: ButtonVariant = 'neutral',
): { button: ReactNode; note: ReactNode } {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const get = useWantedGets(module)?.find((item) => item.id === id);
  const mutation = useGetWanted(module, id, upgrade);
  if (!isAdmin) return { button: null, note: null };

  const isSearching = mutation.isPending || get?.state === 'searching';
  const isBusy = isSearching || get?.state === 'grabbed';
  // Still clickable while it waits its turn: a click gets it right away.
  const isLookedFor = isSearching || get?.state === 'queued';
  const [text, label] = isLookedFor
    ? [t('get.searching'), t('get.searchingNamed', { name })]
    : isBusy
      ? [t('get.onItsWay'), t('get.onItsWayNamed', { name })]
      : upgrade
        ? [t('get.upgrade'), t('get.upgradeNamed', { name })]
        : [t('get.get'), t('get.getNamed', { name })];
  const reason = !isBusy && get?.state === 'failed' ? get.reason : null;

  return {
    button: (
      // aria-disabled, not disabled: a click must not drop the keyboard focus.
      <Button
        variant={isLookedFor || isBusy ? 'neutral' : variant}
        className="min-w-26"
        aria-disabled={isBusy}
        aria-label={label}
        onClick={isBusy ? undefined : () => mutation.mutate()}
      >
        {text}
      </Button>
    ),
    note:
      !isBusy && mutation.isError ? (
        <ErrorMessage className="text-[15px]">{wantedErrorText(t, mutation.error)}</ErrorMessage>
      ) : (
        reason !== null && (
          <p role="status" className="text-[15px] text-problem">
            {wantedReasonText(t, reason)}
          </p>
        )
      ),
  };
}

/** Puts many missing titles at the front of the automatic search. For admins only. */
export function useGetAllButton(
  module: WantedModule,
  of: { q?: string; seriesId?: string },
  label: string,
): { button: ReactNode; note: ReactNode } {
  const { t } = useTranslation();
  const isAdmin = useAuth().user?.role === 'admin';
  const mutation = useGetAllWanted(module);
  if (!isAdmin) return { button: null, note: null };
  // Another search is another list, which nobody has asked for yet.
  const isAboutThis = JSON.stringify(mutation.variables) === JSON.stringify(of);
  const isDone = isAboutThis && (mutation.isPending || mutation.isSuccess);
  const queued = isAboutThis ? mutation.data?.queued : undefined;
  return {
    button: (
      <Button
        variant={isDone ? 'neutral' : 'accent'}
        aria-disabled={isDone}
        onClick={isDone ? undefined : () => mutation.mutate(of)}
      >
        {isDone && queued !== 0 ? t('get.allStarted') : label}
      </Button>
    ),
    note: isAboutThis && mutation.isError ? (
      <ErrorMessage className="text-base">{wantedErrorText(t, mutation.error)}</ErrorMessage>
    ) : (
      queued !== undefined && (
        <p role="status" className="max-w-[80ch] text-base text-ink-soft">
          {queued > 0 ? t('get.allAsked', { count: queued }) : t('get.allNone')}
        </p>
      )
    ),
  };
}
