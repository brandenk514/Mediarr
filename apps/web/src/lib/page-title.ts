import { useEffect } from 'react';

/**
 * Names the tab after the page (#393). A detail page passes its item's name
 * once loaded and a generic one until then, so the previous page's title
 * never lingers.
 */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · Mediarr`;
  }, [title]);
}
