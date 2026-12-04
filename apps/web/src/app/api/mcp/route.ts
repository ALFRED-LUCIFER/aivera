import { whoami } from '@/features/mcp/services/whoami';
import { mcpEndpoint } from '@/server/mcp';

// The MCP server for ChatGPT and Claude (AIV-P1-226, ADR-021): Streamable HTTP, stateless, behind the bearer-token
// guard. Only POST: a stateless server opens no stream, so GET and DELETE are 405.
export const POST = mcpEndpoint([whoami]);
