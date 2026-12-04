import { mcpTool } from '@/server/mcp';

// Declared: the call result of mcpTool. Not a server-action file: every export of an MCP tools file is checked anyway.
export const whoami = mcpTool('member.self', async () => ({}), { name: 'whoami' });

// Undeclared: a hand-made tool, and a function that builds one when called.
export const leak = { name: 'leak', call: async () => ({}) };
export function buildTool() {
  return mcpTool('job.view', async () => ({}), { name: 'whoami' });
}
