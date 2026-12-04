import type { Tx } from '@credalent/db/client';
import { uuidv7 } from '@credalent/db/uuidv7';
import { and, asc, count, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type { JobStore } from '../application/jobs.ts';
import type { Competency, Job, RubricStatus } from '../domain/job.ts';
import { competency, job, jobInScope, publicJob, rubricVersion } from './schema.ts';

const toJob = ({
  payMinMinor,
  payMaxMinor,
  payCurrency,
  nextDeadlineOn,
  nextDeadlineKind,
  ...row
}: typeof job.$inferSelect): Job => ({
  ...row,
  nextDeadline: nextDeadlineOn && nextDeadlineKind ? { on: nextDeadlineOn, kind: nextDeadlineKind } : null,
  payBand:
    payMinMinor !== null && payMaxMinor !== null && payCurrency !== null
      ? { minMinor: payMinMinor, maxMinor: payMaxMinor, currency: payCurrency }
      : null,
});

const competencyColumns = {
  name: competency.name,
  evidenceExpected: competency.evidenceExpected,
  weightPercent: competency.weightPercent,
  levelNeeded: competency.levelNeeded,
  type: competency.type,
  origin: competency.origin,
  packKey: competency.packKey,
  packVersion: competency.packVersion,
};

const jobWhere = (workspaceId: string) => and(eq(job.workspaceId, workspaceId), jobInScope(job.id, job.clientId));

/**
 * The jobs store over a workspace-scoped transaction. The `workspace_id` and job-scope filters here are the first
 * layer; row-level security on the transaction's settings is the second (ADR-005).
 */
export function jobStore(tx: Tx): JobStore {
  const insertCompetencies = async (workspaceId: string, versionId: string, list: Competency[]) => {
    await tx
      .insert(competency)
      .values(list.map((c, position) => ({ ...c, id: uuidv7(), workspaceId, rubricVersionId: versionId, position })));
  };

  return {
    async insertJob({ payBand, nextDeadline, ...values }) {
      await tx.insert(job).values({
        ...values,
        nextDeadlineOn: nextDeadline?.on ?? null,
        nextDeadlineKind: nextDeadline?.kind ?? null,
        payMinMinor: payBand?.minMinor ?? null,
        payMaxMinor: payBand?.maxMinor ?? null,
        payCurrency: payBand?.currency ?? null,
      });
    },
    async getJob(workspaceId, jobId, opts) {
      const query = tx
        .select()
        .from(job)
        .where(and(jobWhere(workspaceId), eq(job.id, jobId)));
      const [row] = opts?.lock ? await query.for('update') : await query;
      return row ? toJob(row) : null;
    },
    async listJobs(workspaceId) {
      const rows = await tx.select().from(job).where(jobWhere(workspaceId)).orderBy(asc(job.createdAt), asc(job.id));
      return rows.map(toJob);
    },
    // No jobInScope here: callers look states up only for jobs listJobs returned, and RLS scopes rubric_version too.
    rubricStates(workspaceId) {
      return tx
        .select({
          jobId: rubricVersion.jobId,
          approved: sql<boolean>`bool_or(${rubricVersion.status} = 'approved')`,
          latest: sql<RubricStatus>`(array_agg(${rubricVersion.status} order by ${rubricVersion.version} desc))[1]`,
        })
        .from(rubricVersion)
        .where(eq(rubricVersion.workspaceId, workspaceId))
        .groupBy(rubricVersion.jobId);
    },
    async latestVersion(workspaceId, jobId) {
      const [row] = await tx
        .select()
        .from(rubricVersion)
        .where(and(eq(rubricVersion.workspaceId, workspaceId), eq(rubricVersion.jobId, jobId)))
        .orderBy(desc(rubricVersion.version))
        .limit(1);
      return row ?? null;
    },
    async getVersion(workspaceId, versionId) {
      const [row] = await tx
        .select()
        .from(rubricVersion)
        .where(and(eq(rubricVersion.workspaceId, workspaceId), eq(rubricVersion.id, versionId)));
      return row ?? null;
    },
    listVersions(workspaceId, jobId) {
      return tx
        .select()
        .from(rubricVersion)
        .where(and(eq(rubricVersion.workspaceId, workspaceId), eq(rubricVersion.jobId, jobId)))
        .orderBy(desc(rubricVersion.version));
    },
    async approvedVersion(workspaceId, jobId) {
      const [row] = await tx
        .select()
        .from(rubricVersion)
        .where(
          and(
            eq(rubricVersion.workspaceId, workspaceId),
            eq(rubricVersion.jobId, jobId),
            eq(rubricVersion.status, 'approved'),
          ),
        );
      return row ?? null;
    },
    competencies(workspaceId, versionId) {
      return tx
        .select(competencyColumns)
        .from(competency)
        .where(and(eq(competency.workspaceId, workspaceId), eq(competency.rubricVersionId, versionId)))
        .orderBy(asc(competency.position));
    },
    competencyNames(workspaceId, versionId) {
      return tx
        .select({ id: competency.id, name: competency.name })
        .from(competency)
        .where(and(eq(competency.workspaceId, workspaceId), eq(competency.rubricVersionId, versionId)))
        .orderBy(asc(competency.position));
    },
    async insertVersion(version, list) {
      await tx.insert(rubricVersion).values(version);
      await insertCompetencies(version.workspaceId, version.id, list);
    },
    async replaceDraft(version, list) {
      const where = and(eq(rubricVersion.workspaceId, version.workspaceId), eq(rubricVersion.id, version.id));
      await tx
        .update(rubricVersion)
        .set({
          successStatement: version.successStatement,
          changeNote: version.changeNote,
          status: version.status,
          revision: version.revision,
          catalogueVersion: version.catalogueVersion,
        })
        .where(where);
      await tx
        .delete(competency)
        .where(and(eq(competency.workspaceId, version.workspaceId), eq(competency.rubricVersionId, version.id)));
      await insertCompetencies(version.workspaceId, version.id, list);
    },
    rubricApprovals(workspaceId, approvedSince) {
      return tx
        .select({
          jobId: job.id,
          title: job.title,
          hiringOwnerUserId: job.hiringOwnerUserId,
          versionId: rubricVersion.id,
          version: rubricVersion.version,
          status: rubricVersion.status,
          approvedAt: rubricVersion.approvedAt,
          approvedBy: rubricVersion.approvedBy,
          sentAt: sql<Date>`coalesce(${rubricVersion.submittedAt}, ${rubricVersion.createdAt})`.mapWith(
            rubricVersion.createdAt,
          ),
        })
        .from(rubricVersion)
        .innerJoin(job, and(eq(job.workspaceId, rubricVersion.workspaceId), eq(job.id, rubricVersion.jobId)))
        .where(
          and(
            jobWhere(workspaceId),
            or(
              eq(rubricVersion.status, 'awaiting_approval'),
              and(eq(rubricVersion.status, 'approved'), gte(rubricVersion.approvedAt, approvedSince)),
            ),
          ),
        )
        .orderBy(asc(job.createdAt), asc(job.id), asc(rubricVersion.version));
    },
    async openRubrics(workspaceId) {
      const rows = await tx
        .select({
          jobId: job.id,
          title: job.title,
          version: rubricVersion.version,
          status: rubricVersion.status,
          since: rubricVersion.createdAt,
        })
        .from(rubricVersion)
        .innerJoin(job, and(eq(job.workspaceId, rubricVersion.workspaceId), eq(job.id, rubricVersion.jobId)))
        .where(and(jobWhere(workspaceId), inArray(rubricVersion.status, ['draft', 'returned'])))
        .orderBy(asc(job.createdAt), asc(job.id));
      return rows.flatMap(({ status, ...row }) =>
        status === 'draft' || status === 'returned' ? [{ ...row, status }] : [],
      );
    },
    async setHiringOwner(workspaceId, jobId, hiringOwnerUserId) {
      await tx
        .update(job)
        .set({ hiringOwnerUserId })
        .where(and(jobWhere(workspaceId), eq(job.id, jobId)));
    },
    async setDetails(workspaceId, jobId, { nextDeadline, ...details }) {
      await tx
        .update(job)
        .set({
          ...details,
          ...(nextDeadline !== undefined && {
            nextDeadlineOn: nextDeadline?.on ?? null,
            nextDeadlineKind: nextDeadline?.kind ?? null,
          }),
        })
        .where(and(jobWhere(workspaceId), eq(job.id, jobId)));
    },
    async setStage(workspaceId, jobId, stage, at, stageBeforeClose = null) {
      await tx
        .update(job)
        .set({ stage, stageBeforeClose, stageChangedAt: at, closedAt: stage === 'closed' ? at : null })
        .where(and(jobWhere(workspaceId), eq(job.id, jobId)));
    },
    async setPublication(workspaceId, jobId, publication) {
      await tx
        .update(job)
        .set(publication)
        .where(and(jobWhere(workspaceId), eq(job.id, jobId)));
    },
    async upsertPublicJob({ jobId, workspaceId, slug, listing, postedAt }) {
      const values = {
        title: listing.title,
        jobType: listing.jobType,
        descriptor: listing.descriptor,
        location: listing.location,
        payMinMinor: listing.payBand?.minMinor ?? null,
        payMaxMinor: listing.payBand?.maxMinor ?? null,
        payCurrency: listing.payBand?.currency ?? null,
        competencies: listing.competencies,
        postedAt,
        open: true,
      };
      await tx
        .insert(publicJob)
        .values({ jobId, workspaceId, slug, ...values })
        .onConflictDoUpdate({ target: publicJob.jobId, set: values });
    },
    async publicSlug(workspaceId, jobId) {
      const [row] = await tx
        .select({ slug: publicJob.slug })
        .from(publicJob)
        .where(and(eq(publicJob.workspaceId, workspaceId), eq(publicJob.jobId, jobId)));
      return row?.slug ?? null;
    },
    async closePublicJob(workspaceId, jobId) {
      await tx
        .update(publicJob)
        .set({ open: false })
        .where(and(eq(publicJob.workspaceId, workspaceId), eq(publicJob.jobId, jobId)));
    },
    async pausePublicJobs(workspaceId, paused) {
      await tx.update(publicJob).set({ paused }).where(eq(publicJob.workspaceId, workspaceId));
    },
    async setStatus(workspaceId, versionId, status, change) {
      await tx
        .update(rubricVersion)
        .set({ status, ...change })
        .where(and(eq(rubricVersion.workspaceId, workspaceId), eq(rubricVersion.id, versionId)));
    },
    // Approved and superseded versions too: the frozen-version triggers let a synthetic job's go (AIV-P1-067).
    async deleteSyntheticJobs(workspaceId) {
      const [real] = await tx
        .select({ id: job.id })
        .from(job)
        .where(and(eq(job.workspaceId, workspaceId), eq(job.synthetic, false)))
        .limit(1);
      if (real) return false;
      await tx.delete(publicJob).where(eq(publicJob.workspaceId, workspaceId));
      await tx.delete(competency).where(eq(competency.workspaceId, workspaceId));
      await tx.delete(rubricVersion).where(eq(rubricVersion.workspaceId, workspaceId));
      await tx.delete(job).where(eq(job.workspaceId, workspaceId));
      return true;
    },
  };
}

/**
 * How many jobs the workspace has, every stage included, for the operator console (ADR-012 point 6). Over the
 * workspace's scoped transaction with the job scope set to all for this transaction only: a count, never a job's fields.
 */
export async function countJobs(tx: Tx, workspaceId: string): Promise<number> {
  await tx.execute(sql`select set_config('app.job_scope', 'all', true)`);
  const [found] = await tx.select({ n: count() }).from(job).where(eq(job.workspaceId, workspaceId));
  return found?.n ?? 0;
}

/**
 * The job's approved rubric version id and its competencies in order, for a worker job in the workspace's scoped
 * transaction (AIV-P1-072), with the job scope lifted to all for these two reads only: a worker acts for the workspace,
 * not for a member with job grants.
 */
export async function approvedRubric(
  tx: Tx,
  workspaceId: string,
  jobId: string,
): Promise<{
  id: string;
  competencies: (Pick<Competency, 'name' | 'evidenceExpected' | 'weightPercent' | 'levelNeeded' | 'type'> & {
    id: string;
    /** The domain pack that seeded it (AIV-P1-064), or null; the first pass asks a QA job for automation code (AIV-P1-020). */
    packKey: string | null;
  })[];
} | null> {
  const [before] = await tx.execute<{ scope: string | null }>(
    sql`select current_setting('app.job_scope', true) as scope, set_config('app.job_scope', 'all', true)`,
  );
  try {
    return await readApproved(tx, workspaceId, jobId);
  } finally {
    // Put the caller's scope back, so a member's transaction never keeps the lifted scope.
    await tx.execute(sql`select set_config('app.job_scope', ${before?.scope ?? ''}, true)`);
  }
}

/** The job's title and hiring owner as the system reads them, with the job scope lifted for this read only. */
async function jobAsSystem(tx: Tx, workspaceId: string, jobId: string) {
  const [before] = await tx.execute<{ scope: string | null }>(
    sql`select current_setting('app.job_scope', true) as scope, set_config('app.job_scope', 'all', true)`,
  );
  try {
    const [found] = await tx
      .select({ title: job.title, hiringOwnerUserId: job.hiringOwnerUserId })
      .from(job)
      .where(and(eq(job.workspaceId, workspaceId), eq(job.id, jobId)));
    return found ?? null;
  } finally {
    await tx.execute(sql`select set_config('app.job_scope', ${before?.scope ?? ''}, true)`);
  }
}

/**
 * The job's title for the candidate upload portal (AIV-P1-041), as the system in the workspace's scoped transaction,
 * with the job scope lifted for this read only, as `approvedRubric` does; null when the workspace has no such job.
 */
export const jobTitle = async (tx: Tx, workspaceId: string, jobId: string): Promise<string | null> =>
  (await jobAsSystem(tx, workspaceId, jobId))?.title ?? null;

/** The job's hiring owner's user id as the system reads it (AIV-P2-026); null with none, or no such job. */
export const jobHiringOwner = async (tx: Tx, workspaceId: string, jobId: string): Promise<string | null> =>
  (await jobAsSystem(tx, workspaceId, jobId))?.hiringOwnerUserId ?? null;

async function readApproved(tx: Tx, workspaceId: string, jobId: string) {
  const [version] = await tx
    .select({ id: rubricVersion.id })
    .from(rubricVersion)
    .where(
      and(
        eq(rubricVersion.workspaceId, workspaceId),
        eq(rubricVersion.jobId, jobId),
        eq(rubricVersion.status, 'approved'),
      ),
    );
  if (!version) return null;
  const competencies = await tx
    .select({
      id: competency.id,
      name: competency.name,
      evidenceExpected: competency.evidenceExpected,
      weightPercent: competency.weightPercent,
      levelNeeded: competency.levelNeeded,
      type: competency.type,
      packKey: competency.packKey,
    })
    .from(competency)
    .where(and(eq(competency.workspaceId, workspaceId), eq(competency.rubricVersionId, version.id)))
    .orderBy(asc(competency.position));
  return { id: version.id, competencies };
}
