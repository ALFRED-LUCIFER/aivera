import type { ListedValue } from '@credalent/observability';
import { z } from 'zod';

// The MCP tools' schemas (AIV-P1-226, ADR-021). An output schema strips every field it does not name, so a tool result
// carries only what ADR-021 point 1 allows to leave UAE North.

/** The assistant that holds the grant, as telemetry and the audit name it. */
export type McpClient = ListedValue<'credalent.mcp.client'>;

const HOSTS: Record<string, McpClient> = {
  'chatgpt.com': 'ChatGPT',
  'openai.com': 'ChatGPT',
  'claude.ai': 'Claude',
  'anthropic.com': 'Claude',
};

// shortcut: named from the client id's host (its metadata document, CIMD); a dynamically registered client (AIV-P1-225)
// is "other" until the grant records the host it was issued to.
/** The assistant behind a grant's client id: its host or a subdomain of it, never a name the client sends. */
export function clientOf(clientId: string): McpClient {
  const host = URL.parse(clientId)?.hostname ?? '';
  return Object.entries(HOSTS).find(([name]) => host === name || host.endsWith(`.${name}`))?.[1] ?? 'other';
}

export const whoamiInput = z.object({});
export const whoamiOutput = z.object({ name: z.string().nullable(), role: z.string(), workspace: z.string() });
