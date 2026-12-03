import type { AssistantContract } from '@credalent/assistant';
import { createAssistant } from '@credalent/assistant/composition';
import { createAudit } from '@credalent/audit/composition';
import { aiOrUnavailable } from './ai';
import { getAssessment } from './assessment';
import { getIdentity } from './auth';
import { getDb } from './db';
import { getDecisions } from './decisions';
import { getEvidence } from './evidence';
import { getIntake } from './intake';
import { getInterviews } from './interviews';
import { getApprovedRubricReads, getJobs } from './jobs';
import { getCandidates } from './people';
import { getWorkspaces } from './workspace';

let assistant: AssistantContract | undefined;
/**
 * The app's one assistant (AIV-P2-028): its read tools and confirmed commands go through the modules' contracts with
 * the member's request context. An app with no AI configured answers "unavailable" instead of failing to start.
 */
export const getAssistant = (): AssistantContract =>
  (assistant ??= createAssistant({
    workspaces: getWorkspaces(),
    jobs: getJobs(),
    approvedRubric: getApprovedRubricReads(),
    assessment: getAssessment(),
    evidence: getEvidence(),
    candidates: getCandidates(),
    intake: getIntake(),
    interviews: getInterviews(),
    decisions: getDecisions(),
    audit: createAudit(getDb()),
    ai: aiOrUnavailable('assistant.answer'),
    memberName: async (userId) => (await getIdentity().getUser(userId))?.displayName ?? null,
  }));
