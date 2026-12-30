import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { WantedGetDto, WantedGetListResponse, WantedModule } from '@mediarr/shared';
import { api } from './api';
import { useAuth } from './auth';
import { refreshLibraryStatus } from './discover';
import { refreshProgress } from './progress';

const queryKey = (module: WantedModule) => ['wanted-gets', module];

/** How soon to look again: a search takes seconds, a place in the queue or a download longer. */
function pollInterval(items: WantedGetDto[] | undefined): number | false {
  if (items?.some(({ state }) => state === 'searching')) return 2_000;
  if (items?.some(({ state }) => state !== 'failed')) return 30_000;
  return false;
}

/** The titles of a module that an admin is getting (#595). Undefined for anyone else, and
 * until they have loaded. */
export function useWantedGets(module: WantedModule): WantedGetDto[] | undefined {
  const isAdmin = useAuth().user?.role === 'admin';
  const { data } = useQuery({
    queryKey: queryKey(module),
    queryFn: () => api.wantedGets(module),
    enabled: isAdmin,
    refetchInterval: ({ state }) => pollInterval(state.data?.items),
  });
  return data?.items;
}

/**
 * Loads the titles of a module again when a download starts or ends, so that
 * lists, statuses and grab histories follow. Once per page or pop-up.
 */
export function useFollowGets(module: WantedModule): void {
  const queryClient = useQueryClient();
  const gets = useWantedGets(module);
  const grabbed = gets
    ?.filter(({ state }) => state === 'grabbed')
    .map(({ id }) => id)
    .sort()
    .join();
  const before = useRef(grabbed);
  useEffect(() => {
    const last = before.current;
    before.current = grabbed;
    if (last === undefined || last === grabbed) return;
    void refreshProgress(queryClient);
    void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    void refreshLibraryStatus(queryClient);
    void queryClient.invalidateQueries({ queryKey: [module] });
  }, [grabbed, module, queryClient]);
}

export function useGetWanted(module: WantedModule, id: string, upgrade: boolean) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.getWanted(module, id, { upgrade }),
    onSuccess: async (started) => {
      // A poll that was sent before the search started must not undo this.
      await queryClient.cancelQueries({ queryKey: queryKey(module) });
      queryClient.setQueryData<WantedGetListResponse>(queryKey(module), (old) => ({
        items: [...(old?.items ?? []).filter((item) => item.id !== id), started],
      }));
    },
  });
}

export function useGetAllWanted(module: WantedModule) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (of: { q?: string; seriesId?: string }) => api.getAllWanted(module, of),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKey(module) }),
  });
}
