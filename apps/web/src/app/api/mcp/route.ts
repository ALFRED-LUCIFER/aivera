import { createJobDraft, getJob, listJobs, listJobTypes } from '@/features/mcp/services/jobs';
import { getCandidateEvidence, getJobProgress, getRanking } from '@/features/mcp/services/assessment';
import { addCvsFromChat, getCvUploadLink } from '@/features/mcp/services/uploads';
import { whoami } from '@/features/mcp/services/whoami';
import { listWorkspaces, switchWorkspace } from '@/features/mcp/services/workspaces';
import { mcpEndpoint } from '@/server/mcp';

// The MCP server for ChatGPT and Claude (AIV-P1-226, ADR-021): Streamable HTTP, stateless, behind the bearer-token
// guard. Only POST: a stateless server opens no stream, so GET and DELETE are 405.
export const POST = mcpEndpoint([
  whoami,
  listWorkspaces,
  switchWorkspace,
  listJobs,
  getJob,
  listJobTypes,
  createJobDraft,
  getCvUploadLink,
  addCvsFromChat,
  getJobProgress,
  getRanking,
  getCandidateEvidence,
]);
