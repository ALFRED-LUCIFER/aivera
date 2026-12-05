import type { InterviewsContract } from '@credalent/interviews';
import { createInterviews } from '@credalent/interviews/composition';
import { findApplication } from '@credalent/intake/composition';
import { questionSet, shownQuestions } from '@/features/scorecard/domain/scorecard.ts';
import { getAssessment } from './assessment';
import { getEvidence } from './evidence';
import { getApprovedRubricReads, getJobs } from './jobs';
import { getAudit } from './operator';
import { getWorkspaces } from './workspace';

let interviews: InterviewsContract | undefined;
/** The app's one interviews module instance; every call takes the request context from `inActiveWorkspace`. */
export const getInterviews = (): InterviewsContract =>
  (interviews ??= createInterviews(
    getWorkspaces(),
    getJobs(),
    getApprovedRubricReads().approvedRubric,
    findApplication,
    undefined,
    // What a confirmed meeting summary (AIV-P1-115) and a submitted scorecard (AIV-P2-006) end in: the assessment's own
    // preview and apply (AIV-P1-117) and the evidence contract's record. Each authorises the member itself; called lazily, so the modules build in any order.
    {
      latestAssessment: (ctx, candidateId, jobId) => getAssessment().getLatestAssessment(ctx, candidateId, jobId),
      previewScoreChange: (ctx, input) => getAssessment().previewScoreChange(ctx, input),
      applyScoreChange: (ctx, input) => getAssessment().applyScoreChange(ctx, input),
      recordSummaryEvidence: (ctx, input) => getEvidence().recordInterviewSummary(ctx, input),
      // A round whose plan names no competencies tests the candidate's evidence gaps (AIV-P2-095).
      interviewGaps: (ctx, candidateId, jobId) => getAssessment().interviewGaps(ctx, candidateId, jobId),
      // A meeting link's set or removal (AIV-P1-197): the tool's name only, never the link (AGENTS.md 1.2).
      auditMeetingLink: (ctx, { interviewId, set, tool }) =>
        getAudit().record(
          { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
          {
            action: set ? 'interview.meeting_link_set' : 'interview.meeting_link_removed',
            subject: { type: 'interview', id: interviewId },
            ...(tool && { after: { tool } }),
          },
        ),
      // A panel change (AIV-P1-281): the interviewer's user id (opaque) and the reason, never a name.
      auditPanel: (ctx, { interviewId, interviewerUserId, added, note }) =>
        getAudit().record(
          { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
          {
            action: added ? 'interview.interviewer_added' : 'interview.interviewer_withdrawn',
            subject: { type: 'interview', id: interviewId },
            ...(note && { note }),
            after: { interviewerUserId },
          },
        ),
      // A submitted scorecard (AIV-P2-006) is judged on the questions its page shows, read as the page reads them.
      suggestedQuestions: async (ctx, candidateId, jobId, rubricVersionId, interviewId) => {
        const latest = await getAssessment().getLatestAssessment(ctx, candidateId, jobId);
        const shown = shownQuestions(
          latest?.rubricVersionId === rubricVersionId,
          questionSet(
            await getInterviews().getGuide(ctx, interviewId),
            await getAssessment().getSuggestedQuestions(ctx, candidateId, jobId),
          ),
        );
        return new Map([...shown].map(([id, questions]) => [id, questions.map((q) => q.text)]));
      },
    },
  ));
