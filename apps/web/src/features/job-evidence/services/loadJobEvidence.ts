import { log } from '@credalent/observability';
import { ForbiddenError, JOB_SCOPED_ROLES } from '@credalent/workspaces';
import { z } from 'zod';
import { getAssessment } from '@/server/assessment';
import { getEvidence } from '@/server/evidence';
import { getIntake } from '@/server/intake';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { inActiveWorkspace } from '@/server/workspace';
import { columnOrder, requestLine, type JobEvidenceData } from '../domain/jobEvidence.ts';

/**
 * The job's evidence by competency (AIV-P1-105): assessment's `evidenceByCompetency` (the ranking's rows and order, a
 * strength word per competency) with the names from intake, the approved rubric's columns, and for admins and
 * recruiters each candidate's open evidence request. 'notFound' for a malformed id or a job the workspace does not have;
 * an interviewer, or a job-scoped member not granted the job, is refused by assessment and gets the 403 page
 * (`inActiveWorkspace`). Null with no workspace. The log line carries ids and counts, never a name or a strength.
 */
export async function loadJobEvidence(jobId: string): Promise<JobEvidenceData | 'notFound' | null> {
  // The layout runs alongside this page, so a malformed id must not reach the database from here either.
  if (!z.uuid().safeParse(jobId).success) return 'notFound';
  const result = await inActiveWorkspace(async (ctx): Promise<JobEvidenceData | 'notFound'> => {
    // Row-level security and the job scope hide the job; a job-scoped member falls through to assessment's refusal.
    const job = await getJobs().getJob(ctx, jobId);
    if (!job && !JOB_SCOPED_ROLES.includes(ctx.role)) return 'notFound';
    const matrix = await getAssessment().evidenceByCompetency(ctx, jobId);
    if (matrix.status === 'awaiting_rubric') return { status: 'awaitingRubric', jobId };
    // Read only after evidenceByCompetency authorised the job; columns from another version are never shown against it.
    const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
    const columns =
      rubric?.id === matrix.rubricVersionId
        ? rubric.competencies
            .toSorted(columnOrder)
            .map((c) => ({ competencyId: c.id, name: c.name, needed: c.levelNeeded }))
        : [];
    const names = new Map(
      (await getIntake().listApplicationsForJob(ctx, jobId)).map((a) => [a.personId, a.displayName] as const),
    );
    // Requests are for those evidence lets read them (`evidence_request.view`); anyone else's page leaves the column out.
    const open = await getEvidence()
      .listOpenRequests(ctx, jobId)
      .catch((error: unknown) => {
        if (error instanceof ForbiddenError) return null;
        throw error;
      });
    const requests = open !== null;
    // The ranking's figures for the next step and the request wording (AIV-P1-278); the same authorisation as above.
    const ranking = await getAssessment().listRanking(ctx, jobId);
    const figures = new Map(ranking.status === 'ranked' ? ranking.rows.map((r) => [r.candidateId, r] as const) : []);
    return {
      status: 'ready',
      jobId,
      jobTitle: job?.title ?? null,
      columns,
      requests,
      rows: matrix.rows.map((row) => ({
        personId: row.candidateId,
        name: names.get(row.candidateId) ?? null,
        cells: Object.fromEntries(row.cells.map((c) => [c.competencyId, c.strength])),
        nothingBacked: (figures.get(row.candidateId)?.backedScore ?? 0) === 0,
        needsMet: figures.get(row.candidateId)?.missingCritical.length === 0,
        ...(open && { request: requestLine(open, row.candidateId) }),
      })),
    };
  });
  if (!result) return null;
  if (result.value !== 'notFound')
    log.info(
      {
        area: 'job-evidence',
        jobId,
        'credalent.assessment.ranked': result.value.status === 'ready' ? result.value.rows.length : 0,
      },
      'evidence by competency listed',
    );
  return result.value;
}
