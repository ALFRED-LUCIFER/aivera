import type { Tx } from '@credalent/db';
import type { EvidenceItemView, Strength } from '@credalent/evidence';
import { ForbiddenError, type Action, type JobResource, type WorkspaceContext } from '@credalent/workspaces';
import {
  assess,
  uncappedScore,
  verifiedScore,
  type Assessment,
  type Confidence,
  type EvidenceLink,
  type RubricInput,
} from '../domain/assess.ts';
import { claimsBand, type ClaimsBand } from '../domain/claimsBand.ts';
import { citedLead, type CitedLead } from '../domain/explain.ts';
import { cellStrength } from '../domain/matrix.ts';
import { scoreHistory, type HistoryStep, type ScoreEntry } from '../domain/history.ts';
import { selectGaps } from '../domain/questions.ts';
import type { Outcome } from '../domain/outcome.ts';
import { withInterviewChanges, type InterviewChange, type Rating } from '../domain/scoreChange.ts';
import type { InterviewChangeRow } from './scoreChange.ts';

export type StoredAssessment = Assessment & {
  id: string;
  workspaceId: string;
  candidateId: string;
  jobId: string;
  assessedAt: Date;
};

/** The store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type AssessmentStore = {
  /** Holds the candidate and job's assessment lock until commit, so concurrent runs store one result, not two. */
  lock(workspaceId: string, candidateId: string, jobId: string): Promise<void>;
  latest(workspaceId: string, candidateId: string, jobId: string): Promise<StoredAssessment | null>;
  /** Per job, the candidates whose latest result predates verified levels (AIV-P1-263), for the one-off backfill. */
  legacy(workspaceId: string): Promise<{ jobId: string; candidateIds: string[] }[]>;
  /**
   * Per job, the candidates whose latest result holds scores other than today's formula gives its own competencies
   * (stored before the cap at the level needed, AIV-P1-271), for the one-off re-score.
   */
  rescorable(workspaceId: string): Promise<{ jobId: string; candidateIds: string[] }[]>;
  byId(workspaceId: string, id: string): Promise<StoredAssessment | null>;
  /** The candidate's applied interview changes for the job, oldest first (AIV-P1-117). */
  interviewChanges(workspaceId: string, candidateId: string, jobId: string): Promise<InterviewChange[]>;
  insertInterviewChanges(rows: InterviewChangeRow[]): Promise<void>;
  /** A scorecard's ratings against the snapshot before it (AIV-P1-127), one row per scorecard and competency. */
  insertOutcomes(rows: InterviewOutcomeRow[]): Promise<void>;
  /** What an apply with this idempotency key stored in the workspace, for whichever candidate, or null. */
  applied(
    workspaceId: string,
    idempotencyKey: string,
  ): Promise<{ result: StoredAssessment; previewId: string; reason: string; competencyId: string } | null>;
  insert(row: StoredAssessment): Promise<void>;
  /** Every result of the job, any rubric version, oldest first. */
  listForJob(workspaceId: string, jobId: string): Promise<StoredAssessment[]>;
  /** `listForJob` for several jobs in one query: every result of those jobs, any rubric version, oldest first. */
  listForJobs(workspaceId: string, jobIds: readonly string[]): Promise<StoredAssessment[]>;
  /** Per job, the candidates with a result on that job's rubric version: one read; jobs with none are absent. */
  assessedOnVersions(
    workspaceId: string,
    versions: readonly { jobId: string; rubricVersionId: string }[],
  ): Promise<Map<string, string[]>>;
  /** Deletes every result of the workspace; its explanations, questions and interview changes cascade (AIV-P2-089). */
  deleteAll(workspaceId: string): Promise<void>;
};

/** One candidate in a job's ranking: their latest result on the job's approved rubric version. */
export type RankingRow = {
  /** The candidates module's opaque person id. */
  candidateId: string;
  /** 1-based, computed at read. */
  rank: number;
  backedScore: number;
  upperBound: number;
  /** The backed score's independently corroborated part (`verifiedScore`); null on a result stored before it. */
  verifiedScore: number | null;
  meetsNeed: number;
  competencyCount: number;
  confidence: Confidence;
  /** Each competency of the result, in its order: proven, claimed and needed levels and weight (Simple mode bars). */
  skills: RankingSkill[];
  /** As stored in `assessment.result`: mandatory competencies proven below the need, evidence to request. */
  missingCritical: string[];
  /** The competencies a Round 1 interview should investigate (`selectGaps`), heaviest first (AIV-P1-114). */
  gaps: string[];
  /** What the row's one-line reason cites (`citedLead`, AIV-P1-165 §9); null when the result cites nothing. */
  cited: CitedLead | null;
  /**
   * With a backed score of 0, the tied band of the "up to" score the row is listed in (AIV-P1-244); null when the backed
   * score is above 0. `rank` stays positional; the page shows the band's first position for every row in it.
   */
  band: ClaimsBand | null;
  assessedAt: Date;
};

export type RankingSkill = {
  competencyId: string;
  weightPercent: number;
  levelNeeded: number;
  proven: number;
  claimed: number;
};

/** A job's ranking: nothing until a rubric version is approved (never ranked from a draft). */
export type JobRanking =
  { status: 'awaiting_rubric' } | { status: 'ranked'; rubricVersionId: string; rows: RankingRow[] };

/** One ranked candidate's strength word per competency of their result (`cellStrength`), in the result's order. */
export type EvidenceRow = {
  candidateId: string;
  rank: number;
  cells: { competencyId: string; strength: Strength | null }[];
};

/** A job's evidence by competency (AIV-P1-105): the ranking's rows, in its order, on the approved rubric version. */
export type JobEvidence =
  { status: 'awaiting_rubric' } | { status: 'ranked'; rubricVersionId: string; rows: EvidenceRow[] };

/** Who assesses: a member (`userId`) or, on the worker, the system (`null`). */
export type Scope = { tx: Tx; workspaceId: string; userId: string | null };

/** The audited summary of a stored result: ids, levels and numbers only (AGENTS.md 1.2). */
export type ScoreSummary = Record<string, string | number | null>;

/**
 * Why the worker assessed again (AIV-P1-172), with the opaque id of what changed: new or moved evidence (the evidence
 * mapping run; a duplicate merge and a new source both arrive as one), a person's resolution of a contradiction, or a
 * newly approved rubric version. An interview-based change names its interview instead.
 * shortcut: a duplicate merge is audited as `evidence` (its mapping run): the merge reaches the assessment only through
 * EvidenceRecorded.v1 → EvidenceMappingRequested.v1 → EvidenceMapped.v1, none of which says why; carry a `cause` on
 * those three events (a v2 of each) to name `merge` here if the score history must tell a merge apart.
 * `note` replaces the entry's default reason: a repository re-read for a newer skill classifier (AIV-P1-182), which
 * those events carry as `classifierVersion`.
 */
export type ScoreCause = { cause: 'evidence' | 'contradiction' | 'rubric'; causeId: string; note?: string };

/**
 * `note` is a person's reason (an interview-based change) or the system's (a repository re-read, AIV-P1-182); without
 * one the entry says it was assessed from the evidence.
 */
export type ScoreChange = { candidateId: string; before: ScoreSummary | null; after: ScoreSummary; note?: string };

/** Scores, confidence, the rubric version and each competency's proven level (`proven:<competency id>`). */
export function summarise(a: Assessment): ScoreSummary {
  return {
    rubricVersionId: a.rubricVersionId,
    backedScore: a.backedScore,
    upperBound: a.upperBound,
    // A change in corroboration alone is a score change the page shows (AIV-P1-263), so the audit records it.
    verifiedScore: verifiedScore(a),
    meetsNeed: a.meetsNeed,
    confidence: a.confidence,
    ...Object.fromEntries(a.competencies.map((c) => [`proven:${c.competencyId}`, c.proven.level])),
  };
}

/** A submitted scorecard's rating of one competency against the prior snapshot (`assessment.interview_outcome`). */
export type InterviewOutcomeRow = {
  workspaceId: string;
  jobId: string;
  scorecardId: string;
  priorSnapshotId: string;
  competencyId: string;
  rating: Rating;
  priorStrength: Strength | null;
  outcome: Outcome | null;
  createdAt: Date;
};

export type Ports = {
  storeFor(tx: Tx): AssessmentStore;
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;
  /** Whether the context's workspace is flagged synthetic (the workspaces contract), for the demo seed's reset. */
  isSyntheticWorkspace(ctx: WorkspaceContext): Promise<boolean>;
  /**
   * The job the candidate applied to as the context may see it, or null: a job-named read is authorised against this
   * stored record, never the request's job id (AIV-P1-091).
   */
  candidateJob(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<JobResource | null>;
  /**
   * The job as the context may see it (null: no such job, or outside the context's job scope) and its approved rubric
   * version id (null: none approved yet).
   */
  rankingJob(
    ctx: WorkspaceContext,
    jobId: string,
  ): Promise<{ resource: JobResource; approvedVersionId: string | null } | null>;
  /** Writes `score.changed` to the audit log in `scope.tx`: the last statement before commit (AGENTS.md 3.6). */
  auditScoreChange(scope: Scope, change: ScoreChange): Promise<void>;
  /** The candidate's `score.changed` audit entries in the workspace, every job's, oldest first, read in `scope.tx`. */
  scoreChanges(scope: Pick<Scope, 'tx' | 'workspaceId'>, candidateId: string): Promise<ScoreEntry[]>;
  /**
   * Who applies to the job now (intake's `candidatesForJob`), so a candidate merged into another (AIV-P1-018) leaves
   * the ranking with their application. Without it every candidate with a result is ranked.
   */
  applicants?: (tx: Tx, workspaceId: string, jobId: string) => Promise<string[]>;
  /**
   * The ranked candidates' evidence for the job in one read (evidence's `readJobEvidenceAsSystem`), for the evidence by
   * competency (AIV-P1-105). Without it that read throws.
   */
  jobEvidence?: (
    tx: Tx,
    workspaceId: string,
    candidateIds: readonly string[],
    jobId: string,
  ) => Promise<EvidenceItemView[]>;
  newId(): string;
  now(): Date;
};

/** What to assess: the approved rubric version and the candidate's evidence for that job, as its contracts return them. */
export type AssessCandidateInput = {
  candidateId: string;
  jobId: string;
  rubric: RubricInput;
  evidence: readonly EvidenceItemView[];
  /** What made the worker assess; audited with the change. */
  cause?: ScoreCause;
};

/**
 * The score's input from the evidence contract: per link only the item id, the competency, the level, the strength
 * and the provenance. Everything else on an item or its source (an "Unusual content in this source" note, the
 * excerpt, the source) is dropped here, so it can never act on the candidate (AGENTS.md 1.5, 1.6).
 */
export function toLinks(candidateId: string, jobId: string, evidence: readonly EvidenceItemView[]): EvidenceLink[] {
  // Another candidate's item can never be cited in this candidate's score, whatever list the caller passed.
  return evidence
    .filter((item) => item.candidateId === candidateId)
    .flatMap((item) =>
      item.competencies
        .filter((c) => c.jobId === jobId)
        .map((c) => ({
          itemId: item.id,
          competencyId: c.competencyId,
          level: c.level,
          strength: item.strength,
          provenance: item.provenance,
        })),
    );
}

// jsonb stores object keys in its own order, so compare with keys sorted.
export const canonical = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).toSorted()) : v,
  );
export const sameResult = (a: Assessment, b: Assessment) => canonical(a) === canonical(b);

export const pickAssessment = (s: StoredAssessment): Assessment => ({
  rubricVersionId: s.rubricVersionId,
  backedScore: s.backedScore,
  upperBound: s.upperBound,
  meetsNeed: s.meetsNeed,
  competencyCount: s.competencyCount,
  missingCritical: s.missingCritical,
  confidence: s.confidence,
  competencies: s.competencies,
});

/**
 * Assesses the candidate and stores the result when it differs from the latest one; every stored result is audited.
 * Authorises nothing: `assessCandidate` checks the member first, and the worker acts for the envelope's workspace.
 * `beforeAudit` writes what belongs to the result (the worker's first pass, AIV-P1-020) before its audit entry, which
 * stays the last write (AGENTS.md 3.6); it also runs on an unchanged result, which writes no audit entry.
 */
export async function recordAssessment(
  { storeFor, auditScoreChange, newId, now }: Pick<Ports, 'storeFor' | 'auditScoreChange' | 'newId' | 'now'>,
  scope: Scope,
  input: AssessCandidateInput,
  beforeAudit?: (stored: StoredAssessment) => Promise<void>,
): Promise<{ stored: StoredAssessment; changed: boolean }> {
  const store = storeFor(scope.tx);
  // Taken again, harmlessly, after the worker's lock before its evidence read (assessForJob).
  // shortcut: `assessCandidate` gets evidence its caller read before this lock, so two concurrent calls can store the
  // older; only tests call it today (the worker scores); lock before the read if a screen ever calls it.
  await store.lock(scope.workspaceId, input.candidateId, input.jobId);
  // A person's applied interview changes stand in every later run (AIV-P1-117); read under the lock.
  // shortcut: changes are keyed by competency id, which belongs to one rubric version, so a newly approved version scores
  // without them; carry them across versions (competency lineage in the jobs module) before a pilot job re-approves its
  // rubric after interviews. They are also keyed by candidate id: a candidate merged into another (AIV-P1-018) keeps
  // theirs on the old id; move them with the merge when a merged candidate has been interviewed.
  const next = assess(
    input.rubric,
    withInterviewChanges(
      toLinks(input.candidateId, input.jobId, input.evidence),
      await store.interviewChanges(scope.workspaceId, input.candidateId, input.jobId),
    ),
  );
  const previous = await store.latest(scope.workspaceId, input.candidateId, input.jobId);
  if (previous && sameResult(pickAssessment(previous), next)) {
    await beforeAudit?.(previous);
    return { stored: previous, changed: false };
  }
  const row: StoredAssessment = {
    ...next,
    id: newId(),
    workspaceId: scope.workspaceId,
    candidateId: input.candidateId,
    jobId: input.jobId,
    assessedAt: now(),
  };
  await store.insert(row);
  await beforeAudit?.(row);
  // Every stored result is a score change (a level, a citation, the rubric version), so every one is audited.
  await auditScoreChange(scope, {
    candidateId: input.candidateId,
    // The stored result ids tell entries apart when only the citations changed.
    before: previous && { resultId: previous.id, ...summarise(pickAssessment(previous)) },
    after: {
      resultId: row.id,
      ...summarise(next),
      ...(input.cause && { cause: input.cause.cause, causeId: input.cause.causeId }),
    },
    ...(input.cause?.note && { note: input.cause.note }),
  });
  return { stored: row, changed: true };
}

/**
 * The job's ranking from its results (oldest first): each candidate's latest on `versionId`, by backed score, then
 * upper bound, then proven work above the need (`uncappedScore`: it orders, but never outranks fit), then who was
 * assessed first for the job. Candidates with a backed score of 0 come after, by tied band of
 * the upper bound (`claimsBand`, AIV-P1-244), then who was assessed first: an exact order between them claims more than
 * a second reading of the CV repeats. A candidate with no result on `versionId` is not ranked yet.
 */
export function rank(results: readonly StoredAssessment[], versionId: string): RankingRow[] {
  // shortcut: "earliest application" is read as the candidate's first assessment for the job, because intake's
  // application dates are not this module's; this also orders the claims-only bands. Take them through a port if the
  // pilot shows the two orders differ.
  const first = new Map<string, number>();
  const latest = new Map<string, StoredAssessment>();
  for (const r of results) {
    if (!first.has(r.candidateId)) first.set(r.candidateId, r.assessedAt.getTime());
    if (r.rubricVersionId === versionId) latest.set(r.candidateId, r);
  }
  const firstOf = (r: StoredAssessment) => first.get(r.candidateId) ?? 0;
  const bandOf = (r: StoredAssessment) => (r.backedScore > 0 ? null : claimsBand(r.upperBound, r.competencyCount));
  // SAFETY: the backed score orders first, so a claim never lifts anyone above backed work (AGENTS.md 1.6).
  const byBound = (a: StoredAssessment, b: StoredAssessment) =>
    a.backedScore > 0 ? b.upperBound - a.upperBound : (bandOf(b)?.from ?? 0) - (bandOf(a)?.from ?? 0);
  return [...latest.values()]
    .toSorted(
      (a, b) =>
        b.backedScore - a.backedScore ||
        byBound(a, b) ||
        uncappedScore(b) - uncappedScore(a) ||
        firstOf(a) - firstOf(b) ||
        a.candidateId.localeCompare(b.candidateId),
    )
    .map((r, i) => ({
      candidateId: r.candidateId,
      rank: i + 1,
      backedScore: r.backedScore,
      upperBound: r.upperBound,
      verifiedScore: verifiedScore(r),
      meetsNeed: r.meetsNeed,
      competencyCount: r.competencyCount,
      confidence: r.confidence,
      skills: r.competencies.map((c) => ({
        competencyId: c.competencyId,
        weightPercent: c.weightPercent,
        levelNeeded: c.levelNeeded,
        proven: c.proven.level,
        claimed: c.claimedLevel,
      })),
      missingCritical: r.missingCritical,
      gaps: selectGaps(r).map((gap) => gap.competencyId),
      cited: citedLead(r),
      band: bandOf(r),
      assessedAt: r.assessedAt,
    }));
}

export function assessmentUseCases(ports: Ports) {
  const { storeFor, authorize, rankingJob, candidateJob, applicants, scoreChanges } = ports;
  const currentApplicants = async (ctx: WorkspaceContext, jobId: string) =>
    applicants && new Set(await applicants(ctx.tx, ctx.workspaceId, jobId));
  /**
   * The job's results of its current applicants, every version, once `action` is authorised on it; null until a rubric
   * version is approved. A job outside the context's job scope is hidden by the jobs module: refused, so nothing says
   * it exists.
   */
  const rankedResults = async (ctx: WorkspaceContext, jobId: string, action: Action) => {
    const job = await rankingJob(ctx, jobId);
    if (!job) throw new ForbiddenError();
    await authorize(ctx, action, job.resource);
    if (!job.approvedVersionId) return null;
    const results = await storeFor(ctx.tx).listForJob(ctx.workspaceId, jobId);
    const current = await currentApplicants(ctx, jobId);
    return {
      versionId: job.approvedVersionId,
      results: current ? results.filter((r) => current.has(r.candidateId)) : results,
    };
  };
  return {
    /**
     * Assesses the candidate and stores the result when it differs from the latest one; every stored result is
     * audited. Nothing is rejected, advanced or sent: the result only orders attention (AGENTS.md 1.5).
     */
    async assessCandidate(ctx: WorkspaceContext, input: AssessCandidateInput): Promise<StoredAssessment> {
      // No job passed on purpose: only admins and recruiters assess; job-scoped roles read scores through their job.
      await authorize(ctx, 'candidate.create');
      return (await recordAssessment(ports, ctx, input)).stored;
    },

    /** The latest assessment of the candidate for the job, or null. Admins and recruiters. */
    async getLatestAssessment(ctx: WorkspaceContext, candidateId: string, jobId: string) {
      await authorize(ctx, 'candidate.view', (await candidateJob(ctx, candidateId, jobId)) ?? undefined);
      return storeFor(ctx.tx).latest(ctx.workspaceId, candidateId, jobId);
    },

    /** Every change of the candidate's score for the job, newest first, from the audit log (AIV-P1-046). */
    async scoreHistory(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<HistoryStep[]> {
      await authorize(ctx, 'candidate.view', (await candidateJob(ctx, candidateId, jobId)) ?? undefined);
      // shortcut: reads the job's results to know this candidate's; add a result-ids read if a job passes ~500 results.
      const ids = (await storeFor(ctx.tx).listForJob(ctx.workspaceId, jobId))
        .filter((r) => r.candidateId === candidateId)
        .map((r) => r.id);
      return ids.length === 0 ? [] : scoreHistory(new Set(ids), await scoreChanges(ctx, candidateId));
    },

    async interviewGaps(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<string[]> {
      await authorize(ctx, 'candidate.view', (await candidateJob(ctx, candidateId, jobId)) ?? undefined);
      const job = await rankingJob(ctx, jobId);
      const latest = await storeFor(ctx.tx).latest(ctx.workspaceId, candidateId, jobId);
      // Only a result on the approved version: another version's competencies are not the interview's to test.
      if (!latest || !job || latest.rubricVersionId !== job.approvedVersionId) return [];
      return selectGaps(latest).map((gap) => gap.competencyId);
    },

    // shortcut: no paging; a pilot job has tens of applicants. Page with the ranked table once a job passes a few hundred.
    async listRanking(ctx: WorkspaceContext, jobId: string): Promise<JobRanking> {
      const ranked = await rankedResults(ctx, jobId, 'candidate.view');
      if (!ranked) return { status: 'awaiting_rubric' };
      return { status: 'ranked', rubricVersionId: ranked.versionId, rows: rank(ranked.results, ranked.versionId) };
    },

    /**
     * `listRanking` for every job asked that the context may see, from one read of their results (My desk, AIV-P1-266).
     * Rows are not filtered by current applicants: the caller joins the applications it reads.
     */
    async listRankings(ctx: WorkspaceContext, jobIds: readonly string[]): Promise<Record<string, JobRanking>> {
      const approved = new Map<string, string | null>();
      // shortcut: one job read per job, as countAssessed; batch it in the jobs contract if a desk holds 50+ open jobs.
      for (const jobId of new Set(jobIds)) {
        const job = await rankingJob(ctx, jobId);
        if (!job) continue;
        await authorize(ctx, 'candidate.view', job.resource);
        approved.set(jobId, job.approvedVersionId);
      }
      // SAFETY: only the jobs the context may see are read and returned, never every job asked (AGENTS.md 1.3).
      const visible = [...approved.keys()];
      const results = await storeFor(ctx.tx).listForJobs(
        ctx.workspaceId,
        visible.filter((id) => approved.get(id)),
      );
      return Object.fromEntries(
        visible.map((jobId): [string, JobRanking] => {
          const versionId = approved.get(jobId);
          return [
            jobId,
            versionId
              ? {
                  status: 'ranked',
                  rubricVersionId: versionId,
                  rows: rank(
                    results.filter((r) => r.jobId === jobId),
                    versionId,
                  ),
                }
              : { status: 'awaiting_rubric' },
          ];
        }),
      );
    },

    // shortcut: no paging, as listRanking; one evidence read for every ranked candidate. Page both together.
    async evidenceByCompetency(ctx: WorkspaceContext, jobId: string): Promise<JobEvidence> {
      // SAFETY: `evidence.matrix` refuses interviewers, who may read only the candidates they interview (AGENTS.md 1.3).
      const ranked = await rankedResults(ctx, jobId, 'evidence.matrix');
      if (!ranked) return { status: 'awaiting_rubric' };
      if (!ports.jobEvidence) throw new Error('The evidence by competency is not wired in this app');
      const rows = rank(ranked.results, ranked.versionId);
      const latest = new Map(
        ranked.results.filter((r) => r.rubricVersionId === ranked.versionId).map((r) => [r.candidateId, r]),
      );
      const evidence = await ports.jobEvidence(
        ctx.tx,
        ctx.workspaceId,
        rows.map((r) => r.candidateId),
        jobId,
      );
      return {
        status: 'ranked',
        rubricVersionId: ranked.versionId,
        rows: rows.map(({ candidateId, rank: position }) => {
          // Each candidate's own items only: `toLinks` keeps another candidate's out of a score the same way.
          const items = new Map(evidence.filter((i) => i.candidateId === candidateId).map((i) => [i.id, i]));
          return {
            candidateId,
            rank: position,
            cells: (latest.get(candidateId)?.competencies ?? []).map((c) => ({
              competencyId: c.competencyId,
              strength: cellStrength(c, items),
            })),
          };
        }),
      };
    },

    /** The demo seed's reset (AIV-P2-089): admins; refuses, deleting nothing, a workspace not flagged synthetic. */
    async purgeSyntheticAssessments(ctx: WorkspaceContext): Promise<void> {
      await authorize(ctx, 'workspace.settings');
      if (!(await ports.isSyntheticWorkspace(ctx))) throw new ForbiddenError();
      await storeFor(ctx.tx).deleteAll(ctx.workspaceId);
    },

    /** Per job, the candidates `listRanking` ranks: the same applicants filter, so "N assessed" matches its rows. */
    async countAssessed(ctx: WorkspaceContext, jobIds: readonly string[]): Promise<Record<string, number>> {
      const versions: { jobId: string; rubricVersionId: string }[] = [];
      // shortcut: one job read, and one applicants read per job with results; a workspace lists tens of jobs. Batch both
      // if the Jobs list outgrows that.
      for (const jobId of jobIds) {
        const job = await rankingJob(ctx, jobId);
        if (!job) throw new ForbiddenError();
        await authorize(ctx, 'candidate.view', job.resource);
        if (job.approvedVersionId) versions.push({ jobId, rubricVersionId: job.approvedVersionId });
      }
      const assessed = await storeFor(ctx.tx).assessedOnVersions(ctx.workspaceId, versions);
      const counts: Record<string, number> = {};
      for (const jobId of jobIds) {
        const ids = assessed.get(jobId) ?? [];
        const current = ids.length > 0 ? await currentApplicants(ctx, jobId) : undefined;
        counts[jobId] = current ? ids.filter((id) => current.has(id)).length : ids.length;
      }
      return counts;
    },
  };
}
