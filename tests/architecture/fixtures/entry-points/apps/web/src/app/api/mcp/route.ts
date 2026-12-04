import { whoami } from '@/features/mcp/services/tools';
import { mcpEndpoint } from '@/server/mcp';

// Declared: the bearer-token guard.
export const POST = mcpEndpoint([whoami]);

// Undeclared: an MCP handler with no guard.
export const GET = async (request: Request) => new Response(await request.text());
