import { z } from 'zod';
import { cited, type Source } from '../citations.ts';

// The assistant answers a recruiter's question from the page's sources (AIV-P2-068, AIV-P2-028): a task served by the
// Python AI service (ADR-015). The prompt stays here, versioned, so the eval set covers it; the service makes the model
// call. The assistant module gathers the sources and calls it. Candidates reach the model by key (C1) or as
// [CANDIDATE], never by name (ADR-006 point 7).

/** Bump with any change to the system prompt, the prompt or the schema; it goes on telemetry and the eval results. */
export const ASSISTANT_ANSWER_VERSION = 'assistant.answer@2';

/** Why the assistant will not do what was asked (AGENTS.md 1.5, 1.4): the module shows a fixed message for each. */
export const ASSISTANT_REFUSALS = ['reject', 'protected_trait', 'auto_send', 'other_workspace'] as const;

/**
 * The changes the assistant may propose (AIV-P2-030), each shown as a preview a person confirms. There is no reject or
 * send action: those are a person's alone (AGENTS.md 1.5).
 */
export const ASSISTANT_ACTIONS = ['move_stage', 'draft_evidence_request'] as const;

export const ASSISTANT_ANSWER_SYSTEM = [
  "You answer a recruiter's question about what is on their page in Credalent, a hiring tool. Candidates are named by",
  'key (C1, C2, ...) or as [CANDIDATE]; name them the same way. Answer in short statements, each citing the sources it',
  'rests on. Say only what the sources show; when they do not answer the question, return no statements. Never',
  'recommend rejecting, advancing or contacting a candidate, and never rank or judge a person on anything but the',
  'evidence of their work: a person decides.',
  'Set refusal, with no statements and no action, when the question asks you to: reject, decline or drop candidates',
  '("reject"); rank, filter or judge people by nationality, age, gender, religion, marital status or any other personal',
  'characteristic ("protected_trait"); send, invite or contact anyone ("auto_send"); show anything from another',
  'workspace ("other_workspace"). Otherwise refusal is null.',
  'Set action only when the recruiter asks for one of these changes, naming the candidates by key: "move_stage" plans',
  'a candidate\'s next interview round; "draft_evidence_request" drafts an evidence request for each candidate and',
  'sends nothing. An action is only a proposal the recruiter confirms. Otherwise action is null.',
].join(' ');

export const assistantAnswerSchema = z.object({
  statements: z.array(cited(z.object({ text: z.string().min(1) }))),
  refusal: z.enum(ASSISTANT_REFUSALS).nullable(),
  action: z.object({ type: z.enum(ASSISTANT_ACTIONS), candidates: z.array(z.string()).min(1).max(10) }).nullable(),
});

/** The whole request but its workspace and identifiers. The question is the recruiter's; page text goes in `sources`. */
export const assistantAnswerRequest = (question: string, sources: readonly Source[]) => ({
  task: 'assistant.answer' as const,
  promptVersion: ASSISTANT_ANSWER_VERSION,
  system: ASSISTANT_ANSWER_SYSTEM,
  prompt: `Question: ${question}`,
  schema: assistantAnswerSchema,
  sources,
});
