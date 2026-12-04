'use client';

import { ConnectedAppsSection } from '@/features/connected-apps/components/ConnectedAppsSection.tsx';
import type { ConnectedApp } from '@/features/connected-apps/domain/connectedApps.ts';
import { useConnectedAppsController } from '@/features/connected-apps/hooks/useConnectedAppsController.ts';

export function ConnectedAppsClient({ apps }: { apps: ConnectedApp[] }) {
  return <ConnectedAppsSection view={useConnectedAppsController(apps)} />;
}
