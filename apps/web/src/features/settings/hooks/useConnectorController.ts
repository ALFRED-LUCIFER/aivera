import { useState } from 'react';
import { connectorChangeSchema, type ConnectorView } from '../domain/connector.ts';
import * as actions from '../services/setConnector.ts';

/**
 * The "ChatGPT and Claude" row (AIV-P1-227): the required reason, then Confirm, the only thing that writes. A confirm
 * with no reason says so and writes nothing; a failed save keeps the reason so it can be tried again.
 */
export function useConnectorController(saved: boolean, services = actions): ConnectorView {
  const [enabled, setEnabled] = useState(saved);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);

  return {
    enabled,
    open,
    onOpenChange(next) {
      setOpen(next);
      setReasonError(false);
    },
    reason,
    onReasonChange: setReason,
    reasonError,
    async onConfirm() {
      if (!connectorChangeSchema.shape.reason.safeParse(reason).success) {
        setReasonError(true);
        return false;
      }
      // Rejecting shows the card's "nothing was changed" message and keeps the dialog open.
      setEnabled(await services.setConnector({ enabled: !enabled, reason }));
      setOpen(false);
      setReason('');
      return true;
    },
  };
}
