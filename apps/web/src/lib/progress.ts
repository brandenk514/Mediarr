import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { ProgressLookupTitleDto, ProgressLookupType } from '@mediarr/shared';
import { api } from './api';

/**
 * After the user watched or marked something, or a title got or lost a file:
 * everything that shows how far they are, or what plays. Home is part of that.
 */
export async function refreshProgress(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['progress'] }),
    queryClient.invalidateQueries({ queryKey: ['home'] }),
  ]);
}

/** Per request; the ids are in its address, whose length has a limit. */
const LOOKUP_SIZE = 50;

interface Waiting {
  key: string;
  resolve: (progress: ProgressLookupTitleDto | null) => void;
  reject: (error: unknown) => void;
}

let waiting: Waiting[] = [];

async function send(batch: Waiting[]): Promise<void> {
  try {
    const { titles } = await api.progressLookup([...new Set(batch.map(({ key }) => key))]);
    const found = new Map(titles.map((title) => [`${title.type}:${title.id}`, title]));
    // Left out when its module was hidden a moment ago.
    for (const { key, resolve } of batch) resolve(found.get(key) ?? null);
  } catch (error) {
    for (const { reject } of batch) reject(error);
  }
}

/** Many tiles ask at the same moment, so they share a request. */
function lookUp(type: ProgressLookupType, id: string): Promise<ProgressLookupTitleDto | null> {
  return new Promise((resolve, reject) => {
    waiting.push({ key: `${type}:${id}`, resolve, reject });
    if (waiting.length > 1) return;
    queueMicrotask(() => {
      const all = waiting;
      waiting = [];
      for (let i = 0; i < all.length; i += LOOKUP_SIZE) void send(all.slice(i, i + LOOKUP_SIZE));
    });
  });
}

/**
 * How far the user is in a title of the library (#614), for its tile or its
 * Play button. Undefined until it is known, and without a `type`.
 */
export function useTileProgress(
  type: ProgressLookupType | null,
  id: string,
): ProgressLookupTitleDto | undefined {
  const query = useQuery({
    queryKey: ['progress', 'lookup', type, id],
    queryFn: () => (type === null ? null : lookUp(type, id)),
    enabled: type !== null,
  });
  return query.data ?? undefined;
}

/** Which editions of a book the reader can open (#440), for its pop-up. */
export function useReadingBook(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['progress', 'reading', id],
    queryFn: () => api.readingBook(id),
    enabled,
  });
}

/** How far the user is in a movie, an album or a book, for its pop-up (#614). */
export function useTitleProgress(type: 'movie' | 'album' | 'book', id: string, enabled = true) {
  return useQuery({
    queryKey: ['progress', type, id],
    queryFn: () => api.titleProgress(type, id),
    enabled,
  });
}
