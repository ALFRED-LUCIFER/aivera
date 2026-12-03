import { useRef, useState } from 'react';
import type { DeleteDataModel, DeleteRequestResult } from '../domain/deleteData.ts';
import * as actions from '../services/deleteData.ts';

/** The delete-data page's one button (AIV-P2-090): asks once through the link's token; a repeat says it is already in. */
export function useDeleteDataController(
  token: string,
  services: Pick<typeof actions, 'requestDataDeletion'> = actions,
): DeleteDataModel {
  const [result, setResult] = useState<DeleteRequestResult | null>(null);
  const [pending, setPending] = useState(false);
  // A ref, not state: two presses in one tick both see the state from before.
  const busy = useRef(false);
  async function request() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setResult(await services.requestDataDeletion(token).catch(() => 'failed' as const));
    setPending(false);
    busy.current = false;
  }
  return { result, pending, onRequest: () => void request() };
}
