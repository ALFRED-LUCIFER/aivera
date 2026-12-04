import { useState } from 'react';
import type { ConnectedApp, ConnectedAppsView } from '../domain/connectedApps.ts';
import * as actions from '../services/disconnect.ts';

/** The list (AIV-P1-228): "Disconnect" opens a confirmation; Confirm revokes, and the row goes once the server says so. */
export function useConnectedAppsController(saved: ConnectedApp[], services = actions): ConnectedAppsView {
  const [apps, setApps] = useState(saved);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [disconnected, setDisconnected] = useState<string | null>(null);
  const confirming = apps.find((app) => app.id === confirmingId) ?? null;

  return {
    apps,
    confirming,
    pending,
    failed,
    disconnected,
    onDisconnect(id) {
      setConfirmingId(id);
      setFailed(false);
    },
    onCancel: () => setConfirmingId(null),
    async onConfirm() {
      if (!confirming) return;
      setPending(true);
      setFailed(false);
      try {
        await services.disconnectApp({ grantId: confirming.id });
        setApps((current) => current.filter((app) => app.id !== confirming.id));
        setDisconnected(confirming.name);
        setConfirmingId(null);
      } catch {
        setFailed(true);
      } finally {
        setPending(false);
      }
    },
  };
}
