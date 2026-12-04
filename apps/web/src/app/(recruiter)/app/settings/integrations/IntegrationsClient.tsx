'use client';

import { IntegrationsSection } from '@/features/settings/components/IntegrationsSection.tsx';
import { useConnectorController } from '@/features/settings/hooks/useConnectorController.ts';

export function IntegrationsClient(props: { connectorEnabled: boolean; canEdit: boolean; workspace: string }) {
  return (
    <IntegrationsSection
      view={useConnectorController(props.connectorEnabled)}
      canEdit={props.canEdit}
      workspace={props.workspace}
    />
  );
}
