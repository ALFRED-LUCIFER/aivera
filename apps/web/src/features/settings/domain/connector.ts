// ChatGPT and Claude on or off for the workspace (AIV-P1-227, ADR-021 point 2). Pure: no React, no I/O (ADR-003). The
// rule (a reason of 1 to 500 characters) is the workspaces module's; the server action validates with the same schema.
import { CONNECTOR_REASON_MAX, connectorChangeSchema } from '@credalent/workspaces';

export { CONNECTOR_REASON_MAX, connectorChangeSchema };

/** The privacy policy, as the emails link it. */
// shortcut: /privacy is a 404 until AIV-P5-011 (#195) publishes the policy naming OpenAI and Anthropic (ADR-021 point 7);
// the link needs no change then.
export const PRIVACY_HREF = '/privacy';

/** What the Integrations row shows and does; the controller hook builds it and the component renders it. */
export type ConnectorView = {
  enabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reason: string;
  onReasonChange: (reason: string) => void;
  /** Shown once a confirm was tried with no reason. */
  reasonError: boolean;
  /** Resolves false (nothing tried) with no reason; rejects when the change was not saved. */
  onConfirm: () => Promise<boolean>;
};
