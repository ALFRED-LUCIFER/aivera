// "Connected apps" (AIV-P1-228): the assistants a member connected, which act as them. Pure: no React, no I/O (ADR-003).
import { z } from 'zod';

/** One live connection: its name from the hosts' allowlist (never one a client sent), and ISO times. */
export type ConnectedApp = { id: string; name: string; connectedAt: string; lastUsedAt: string };

/** "Disconnect": the grant's opaque id only; whose it is comes from the session, never the request. */
export const disconnectInput = z.object({ grantId: z.uuid() });

/** What the list shows and does; the controller hook builds it and the component renders it. */
export type ConnectedAppsView = {
  apps: ConnectedApp[];
  /** The app whose "Disconnect" confirmation is open, or null. */
  confirming: ConnectedApp | null;
  pending: boolean;
  /** The last disconnect failed; the confirmation stays open to try again. */
  failed: boolean;
  /** The name of the app just disconnected, announced once. */
  disconnected: string | null;
  onDisconnect: (id: string) => void;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
};
