import { z } from 'zod';

// A change the assistant proposes (AIV-P2-030, AGENTS.md 1.5): stored, shown as a preview, applied only when the
// member who asked confirms it, once, within 15 minutes, and only if what it was built on has not changed since.
// Rejecting someone is not an action: there is no type for it, and the model's schema has none either.

export const PROPOSAL_TTL_MS = 15 * 60 * 1000;

/**
 * `move_stage`: plan the candidate's next interview round after the held round `round` (interview `interviewId`),
 * through the interviews module. `draft_evidence_request`: draft an evidence request for the candidate's open claims,
 * through the evidence module; nothing is sent.
 */
export const proposedActionSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('move_stage'),
    candidateId: z.uuid(),
    jobId: z.uuid(),
    interviewId: z.uuid(),
    round: z.int().min(1),
  }),
  z.strictObject({ type: z.literal('draft_evidence_request'), candidateId: z.uuid(), jobId: z.uuid() }),
]);
export type ProposedAction = z.infer<typeof proposedActionSchema>;

export type Proposal = {
  id: string;
  workspaceId: string;
  /** The member who asked; only they may confirm it. */
  userId: string;
  action: ProposedAction;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
};

/**
 * What the preview card shows: the person and, for a move, the round held and the round proposed with the number of
 * evidence-linked questions its scorecard will carry. Nothing here has been applied.
 */
export type PreviewBody =
  | { type: 'move_stage'; candidateName: string; fromRound: number; toRound: number; questions: number }
  | { type: 'draft_evidence_request'; candidateName: string };
export type Preview = PreviewBody & { proposalId: string };

/**
 * Why a person asked about got no preview: their last round is not held yet, their next round is already planned, the
 * job's plan has no next round, nothing rests on a claim, or an evidence request is already open.
 */
export type Skipped = {
  candidateName: string;
  reason: 'not_held' | 'next_round_planned' | 'no_next_round' | 'nothing_to_request' | 'open_request';
};

export const expired = (proposal: Pick<Proposal, 'expiresAt'>, now: Date) => proposal.expiresAt <= now;

export class AssistantError extends Error {
  readonly code: 'proposal_not_found' | 'proposal_expired';
  constructor(code: AssistantError['code']) {
    super(code === 'proposal_expired' ? 'This preview has expired. Ask again.' : 'This preview is not available.');
    this.name = 'AssistantError';
    this.code = code;
  }
}
