import { useEffect } from 'react';
import { useIsCovered } from './pop-up';

/**
 * Names the tab after the page (#393). A title passes its name once loaded
 * and a generic one until then, so the previous page's title never lingers.
 * Under a pop-up, the page takes its title back when the pop-up closes.
 */
export function usePageTitle(title: string): void {
  const isCovered = useIsCovered();
  useEffect(() => {
    if (!isCovered) document.title = `${title} · Mediarr`;
  }, [title, isCovered]);
}
