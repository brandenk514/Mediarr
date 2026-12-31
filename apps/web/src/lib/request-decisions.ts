import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { MediaRequestDto } from '@mediarr/shared';
import { api, ApiError } from './api';
import { errorCode, requestErrorText } from './error-text';
import { refreshRequests, requestKind } from './requests';
import { useShowToast } from './toast';

export type Decision = 'approve' | 'decline' | 'undo' | 'cancel';

/** The request itself is gone or decided, so it leaves the list that would say why. */
const GONE = ['not_found', 'already_decided', 'not_decided'];

function without<T>(map: ReadonlyMap<string, T>, id: string): ReadonlyMap<string, T> {
  const rest = new Map(map);
  rest.delete(id);
  return rest;
}

/**
 * Deciding on the Requests page (#344). What was decided stays in its place with
 * an Undo button until the user leaves, instead of jumping to another list.
 */
export function useDecisions() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const show = useShowToast();
  const [decided, setDecided] = useState<ReadonlyMap<string, MediaRequestDto>>(new Map());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [busy, setBusy] = useState<ReadonlyMap<string, Decision>>(new Map());
  const [isApprovingAll, setApprovingAll] = useState(false);

  async function save({ id, title: name }: MediaRequestDto, decision: Decision): Promise<void> {
    switch (decision) {
      case 'approve':
      case 'decline': {
        const outcome = await (decision === 'approve' ? api.approveRequest : api.declineRequest)(id);
        setDecided((all) => new Map(all).set(id, outcome));
        return;
      }
      case 'undo':
        await api.undoRequest(id);
        return;
      case 'cancel':
        await api.cancelRequest(id);
        show({ text: t('requests.done.cancelled', { name }) });
    }
  }

  async function run(request: MediaRequestDto, decision: Decision, refresh = true): Promise<void> {
    const { id } = request;
    setErrors((all) => without(all, id));
    setBusy((all) => new Map(all).set(id, decision));
    let isUndone = decision === 'undo';
    try {
      await save(request, decision);
    } catch (error) {
      const text = requestErrorText(t, error, requestKind(request));
      const code = error instanceof ApiError ? errorCode(error) : null;
      if (code !== null && GONE.includes(code)) show({ text });
      else {
        isUndone = false;
        setErrors((all) => new Map(all).set(id, text));
      }
    }
    if (refresh) await refreshRequests(queryClient);
    // Only now is it among the pending ones again, and stays where it is.
    if (isUndone) setDecided((all) => without(all, id));
    setBusy((all) => without(all, id));
  }

  return {
    decided,
    errors,
    isApprovingAll,
    isBusy: (id: string) => isApprovingAll || busy.has(id),
    run: (request: MediaRequestDto, decision: Decision) => run(request, decision),
    /** One after the other; those that fail stay and say why. */
    approveAll: async (requests: MediaRequestDto[]) => {
      setApprovingAll(true);
      for (const request of requests) await run(request, 'approve', false);
      await refreshRequests(queryClient);
      setApprovingAll(false);
    },
  };
}
