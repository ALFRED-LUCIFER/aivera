import { mcpSessionTool, mcpTool, mcpWriteTool } from '@/server/mcp';
import { workspaceAction } from '@/server/workspace';

// Declared: the call result of mcpTool, mcpWriteTool or mcpSessionTool. Not a server-action file: every export of an MCP
// tools file is checked anyway.
export const whoami = mcpTool('member.self', async () => ({}), { name: 'whoami' });
export const listWorkspaces = mcpSessionTool(async () => ({}), { name: 'list_workspaces' });
export const createJobDraft = mcpWriteTool('job.create', { preview: async () => ({}), apply: async () => ({}) }, {});

// Undeclared: a hand-made tool, a function that builds one when called, and a server action, which is no tool.
export const leak = { name: 'leak', call: async () => ({}) };
export function buildTool() {
  return mcpTool('job.view', async () => ({}), { name: 'whoami' });
}
export const action = workspaceAction('job.view', async () => ({}), {});
