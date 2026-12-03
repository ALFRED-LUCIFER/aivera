// The only public surface of @credalent/assistant (ADR-002).
import type { WorkspaceContext } from '@credalent/workspaces';
import type { Answer, ConfirmResult } from '../application/assistant.ts';
import type { ContextLine } from '../domain/context.ts';

export type { Answer, AnswerCitation, AnswerStatement, ConfirmResult, Refusal } from '../application/assistant.ts';
export { askInputSchema, pageContextSchema, PAGES, QUESTION_MAX } from '../domain/context.ts';
export type { AskInput, ContextLine, Page, PageContext } from '../domain/context.ts';
export { AssistantError, PROPOSAL_TTL_MS } from '../domain/proposal.ts';
export type { Preview, Skipped } from '../domain/proposal.ts';

/** Every call takes the request context from `WorkspacesContract.withWorkspace` and runs in its scoped transaction. */
export interface AssistantContract {
  /**
   * What the drawer's "Context: …" line is built from for a page (`pageContextSchema`). Admins and recruiters
   * (`assistant.ask`); `ForbiddenError` for anyone else, and for a job, candidate, pack or interview id the member may
   * not see (another workspace's included). Writes nothing.
   */
  describeContext(ctx: WorkspaceContext, context: unknown): Promise<ContextLine>;
  /**
   * Answers a question about the page (`askInputSchema`). The page's read tools run as the member; one call to
   * `@credalent/ai`'s `assistant.answer` follows, with candidates as keys, never names. Every statement cites only
   * sources the tools returned, each with a label and a link in this workspace; an answer the citation contract
   * rejects twice is `unanswered`, a model that cannot be reached `unavailable`. A request to reject, to rank by a
   * personal characteristic, to contact anyone or to read another workspace is `refused` with no action. A proposed
   * change is stored as a proposal and returned as a preview: nothing else changes. Stores the turn, kept 90 days.
   * `ForbiddenError` as `describeContext`, before anything reaches the model; a zod error for a malformed input.
   */
  ask(ctx: WorkspaceContext, input: unknown): Promise<Answer>;
  /**
   * Applies the member's own proposal, once, within 15 minutes: the owning module's command runs as the member, with
   * their permissions, then `assistant.confirmed` is audited ("Proposed by Credalent, confirmed by <name>"). When what
   * the preview showed has changed, nothing is applied and a new preview (or why there is none) comes back. Throws
   * `AssistantError` (`proposal_not_found`: used, another member's, absent; `proposal_expired`), `ForbiddenError`.
   */
  confirmAction(ctx: WorkspaceContext, proposalId: string): Promise<ConfirmResult>;
}
