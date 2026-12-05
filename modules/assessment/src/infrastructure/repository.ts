import type { Tx } from '@credalent/db/client';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { AssessmentStore } from '../application/assessment.ts';
import type { ExplanationStore } from '../application/explain.ts';
import type { FirstPassStore } from '../application/firstPass.ts';
import type { QuestionStore } from '../application/questions.ts';
import { scoresOf } from '../domain/assess.ts';
import { explanation, firstPass, interviewChange, interviewOutcome, result, suggestedQuestions } from './schema.ts';

/**
 * The assessment store over a workspace-scoped transaction. The `workspace_id` filter here is the first layer;
 * row-level security on the transaction's `app.workspace_id` is the second (ADR-005).
 */
export function assessmentStore(tx: Tx): AssessmentStore {
  return {
    async lock(workspaceId, candidateId, jobId) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`assessment:${workspaceId}:${candidateId}:${jobId}`}))`,
      );
    },
    async latest(workspaceId, candidateId, jobId) {
      const [row] = await tx
        .select()
        .from(result)
        .where(and(eq(result.workspaceId, workspaceId), eq(result.candidateId, candidateId), eq(result.jobId, jobId)))
        .orderBy(desc(result.assessedAt), desc(result.id))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      await tx.insert(result).values(row);
    },
    async legacy(workspaceId) {
      // Each candidate and job's latest result, and whether it predates verified levels (AIV-P1-263).
      const latest = await tx
        .selectDistinctOn([result.candidateId, result.jobId], {
          candidateId: result.candidateId,
          jobId: result.jobId,
          legacy: sql<boolean>`jsonb_array_length(${result.competencies}) > 0 and ${result.competencies} -> 0 -> 'verifiedLevel' is null`,
        })
        .from(result)
        .where(eq(result.workspaceId, workspaceId))
        .orderBy(result.candidateId, result.jobId, desc(result.assessedAt), desc(result.id));
      const jobs = new Map<string, string[]>();
      for (const r of latest) if (r.legacy) jobs.set(r.jobId, [...(jobs.get(r.jobId) ?? []), r.candidateId]);
      return [...jobs].map(([jobId, candidateIds]) => ({ jobId, candidateIds }));
    },
    async rescorable(workspaceId) {
      const latest = await tx
        .selectDistinctOn([result.candidateId, result.jobId], {
          candidateId: result.candidateId,
          jobId: result.jobId,
          backedScore: result.backedScore,
          upperBound: result.upperBound,
          competencies: result.competencies,
        })
        .from(result)
        .where(eq(result.workspaceId, workspaceId))
        .orderBy(result.candidateId, result.jobId, desc(result.assessedAt), desc(result.id));
      const jobs = new Map<string, string[]>();
      for (const r of latest) {
        const now = scoresOf(r);
        if (now.backedScore !== r.backedScore || now.upperBound !== r.upperBound)
          jobs.set(r.jobId, [...(jobs.get(r.jobId) ?? []), r.candidateId]);
      }
      return [...jobs].map(([jobId, candidateIds]) => ({ jobId, candidateIds }));
    },
    async byId(workspaceId, id) {
      const [row] = await tx
        .select()
        .from(result)
        .where(and(eq(result.workspaceId, workspaceId), eq(result.id, id)));
      return row ?? null;
    },
    interviewChanges(workspaceId, candidateId, jobId) {
      return tx
        .select({
          competencyId: interviewChange.competencyId,
          sourceId: interviewChange.sourceId,
          rating: interviewChange.rating,
          level: interviewChange.level,
          itemIds: interviewChange.itemIds,
        })
        .from(interviewChange)
        .where(
          and(
            eq(interviewChange.workspaceId, workspaceId),
            eq(interviewChange.candidateId, candidateId),
            eq(interviewChange.jobId, jobId),
          ),
        )
        .orderBy(asc(interviewChange.appliedAt), asc(interviewChange.id));
    },
    async insertInterviewChanges(rows) {
      await tx.insert(interviewChange).values(rows);
    },
    async insertOutcomes(rows) {
      await tx.insert(interviewOutcome).values(rows);
    },
    async applied(workspaceId, idempotencyKey) {
      const [row] = await tx
        .select({
          result,
          previewId: interviewChange.previewId,
          reason: interviewChange.reason,
          competencyId: interviewChange.competencyId,
        })
        .from(interviewChange)
        .innerJoin(result, and(eq(result.id, interviewChange.resultId), eq(result.workspaceId, workspaceId)))
        .where(and(eq(interviewChange.workspaceId, workspaceId), eq(interviewChange.idempotencyKey, idempotencyKey)))
        .limit(1);
      return row ?? null;
    },
    listForJob(workspaceId, jobId) {
      return tx
        .select()
        .from(result)
        .where(and(eq(result.workspaceId, workspaceId), eq(result.jobId, jobId)))
        .orderBy(asc(result.assessedAt), asc(result.id));
    },
    async listForJobs(workspaceId, jobIds) {
      if (jobIds.length === 0) return [];
      return tx
        .select()
        .from(result)
        .where(and(eq(result.workspaceId, workspaceId), inArray(result.jobId, [...jobIds])))
        .orderBy(asc(result.assessedAt), asc(result.id));
    },
    async assessedOnVersions(workspaceId, versions) {
      if (versions.length === 0) return new Map();
      const pairs = sql.join(
        versions.map((v) => sql`(${v.jobId}::uuid, ${v.rubricVersionId}::uuid)`),
        sql`, `,
      );
      const rows = await tx
        .selectDistinct({ jobId: result.jobId, candidateId: result.candidateId })
        .from(result)
        .where(
          and(eq(result.workspaceId, workspaceId), sql`(${result.jobId}, ${result.rubricVersionId}) in (${pairs})`),
        );
      const assessed = new Map<string, string[]>();
      for (const r of rows) assessed.set(r.jobId, [...(assessed.get(r.jobId) ?? []), r.candidateId]);
      return assessed;
    },
    async deleteAll(workspaceId) {
      await tx.delete(result).where(eq(result.workspaceId, workspaceId));
    },
  };
}

/** The explanation cache over a workspace-scoped transaction: the same two layers as `assessmentStore`. */
export function explanationStore(tx: Tx): ExplanationStore {
  return {
    async get(workspaceId, resultId, promptVersion) {
      const [row] = await tx
        .select({ statements: explanation.statements })
        .from(explanation)
        .where(
          and(
            eq(explanation.workspaceId, workspaceId),
            eq(explanation.resultId, resultId),
            eq(explanation.promptVersion, promptVersion),
          ),
        );
      return row?.statements ?? null;
    },
    async put(row) {
      // Two requests may explain the same snapshot at once: the first answer stands, the other is dropped.
      await tx.insert(explanation).values(row).onConflictDoNothing();
    },
  };
}

/** The suggested questions over a workspace-scoped transaction: the same two layers as `assessmentStore`. */
export function questionStore(tx: Tx): QuestionStore {
  return {
    async latest(workspaceId, candidateId, jobId, rubricVersionId) {
      const [row] = await tx
        .select({
          resultId: suggestedQuestions.resultId,
          gaps: suggestedQuestions.gaps,
          createdAt: suggestedQuestions.createdAt,
        })
        .from(suggestedQuestions)
        .innerJoin(result, and(eq(result.id, suggestedQuestions.resultId), eq(result.workspaceId, workspaceId)))
        .where(
          and(
            eq(suggestedQuestions.workspaceId, workspaceId),
            eq(result.candidateId, candidateId),
            eq(result.jobId, jobId),
            eq(result.rubricVersionId, rubricVersionId),
          ),
        )
        .orderBy(desc(result.assessedAt), desc(result.id))
        .limit(1);
      return row ?? null;
    },
    async put(row) {
      // Two requests may ask for the same snapshot at once: the first answer stands, the other is dropped.
      await tx.insert(suggestedQuestions).values(row).onConflictDoNothing();
    },
  };
}

export function firstPassStore(tx: Tx): FirstPassStore {
  return {
    async has(workspaceId, resultId) {
      const found = await tx
        .select({ resultId: firstPass.resultId })
        .from(firstPass)
        .where(and(eq(firstPass.workspaceId, workspaceId), eq(firstPass.resultId, resultId)));
      return found.length > 0;
    },
    async put(row) {
      // The worker holds the candidate-and-job lock, so a second writer for one result is a redelivery: the first stands.
      await tx.insert(firstPass).values(row).onConflictDoNothing();
    },
    // The newest result with a first pass: one stored since by an interview change or `assessCandidate` has none, so the
    // older pass shows (on the same evidence) until the worker next runs.
    async latest(workspaceId, candidateId, jobId, rubricVersionId) {
      const [row] = await tx
        .select({
          resultId: firstPass.resultId,
          backed: firstPass.backed,
          mustHaves: firstPass.mustHaves,
          nextStep: firstPass.nextStep,
          restsOn: firstPass.restsOn,
        })
        .from(firstPass)
        .innerJoin(result, and(eq(result.id, firstPass.resultId), eq(result.workspaceId, workspaceId)))
        .where(
          and(
            eq(firstPass.workspaceId, workspaceId),
            eq(result.candidateId, candidateId),
            eq(result.jobId, jobId),
            eq(result.rubricVersionId, rubricVersionId),
          ),
        )
        .orderBy(desc(result.assessedAt), desc(result.id))
        .limit(1);
      return row ? { ...row, restsOn: row.restsOn ?? null } : null;
    },
    async latestForJob(workspaceId, jobId, rubricVersionId) {
      // DISTINCT ON keeps each candidate's newest result with a first pass, as `latest` does for one.
      const rows = await tx
        .selectDistinctOn([result.candidateId], {
          candidateId: result.candidateId,
          resultId: firstPass.resultId,
          backed: firstPass.backed,
          mustHaves: firstPass.mustHaves,
          nextStep: firstPass.nextStep,
          restsOn: firstPass.restsOn,
        })
        .from(firstPass)
        .innerJoin(result, and(eq(result.id, firstPass.resultId), eq(result.workspaceId, workspaceId)))
        .where(
          and(
            eq(firstPass.workspaceId, workspaceId),
            eq(result.jobId, jobId),
            eq(result.rubricVersionId, rubricVersionId),
          ),
        )
        .orderBy(result.candidateId, desc(result.assessedAt), desc(result.id));
      return rows.map((row) => ({ ...row, restsOn: row.restsOn ?? null }));
    },
  };
}
