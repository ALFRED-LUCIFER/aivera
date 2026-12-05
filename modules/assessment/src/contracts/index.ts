// The only public surface of @credalent/assessment (ADR-002). It imports nothing from billing or portfolio (AGENTS.md 1.8,
// rule `paying-never-changes-ranking`) nor from candidate-accounts (rule `recruiter-side-no-candidate-accounts`).
import type { InWorkspace, WorkspaceContext } from '@credalent/workspaces';
import type { AssessCandidateInput, JobEvidence, JobRanking, StoredAssessment } from '../application/assessment.ts';
import type { RankingExplanation } from '../application/explain.ts';
import type { FirstPassView, JobFirstPasses } from '../application/firstPass.ts';
import type { SuggestQuestionsResult, SuggestedQuestions } from '../application/questions.ts';
import type { Tradeoffs } from '../application/tradeoffs.ts';
import type { FeedbackInput, ReasonCode, Verdict } from '../domain/feedback.ts';
import type { Outcome } from '../domain/outcome.ts';
import type { HistoryStep } from '../domain/history.ts';
import type { ApplyScoreChangeInput, ScoreChangeInput, ScoreChangePreview } from '../application/scoreChange.ts';

export { ScoreChangeError } from '../application/scoreChange.ts';
export type {
  ApplyScoreChangeInput,
  ScoreChangeErrorCode,
  ScoreChangeInput,
  ScoreChangePreview,
} from '../application/scoreChange.ts';
export { RATINGS } from '../domain/scoreChange.ts';
// The pure scoring formula, so the demo seed and its tests compute scores instead of writing them (AIV-P1-109).
export { assess } from '../domain/assess.ts';
export type { CompetencyState, NoChange, Rating } from '../domain/scoreChange.ts';
export type {
  Assessment,
  CompetencyResult,
  Confidence,
  EvidenceLink,
  Level,
  Proven,
  RubricCompetency,
  RubricInput,
} from '../domain/assess.ts';
export type {
  AssessCandidateInput,
  JobEvidence,
  JobRanking,
  RankingRow,
  RankingSkill,
  StoredAssessment,
} from '../application/assessment.ts';
export type { RankingExplanation } from '../application/explain.ts';
export type { FirstPass, FirstPassView, JobFirstPasses } from '../application/firstPass.ts';
export { NEXT_STEPS, worthYourTime } from '../domain/firstPass.ts';
export type { MustHave, NextStep, RestsOn } from '../domain/firstPass.ts';
export type { ClaimsBand } from '../domain/claimsBand.ts';
export type { HistoryStep } from '../domain/history.ts';
export type { CitedLead, ExplanationCitation, ExplanationStatement } from '../domain/explain.ts';
export type { SuggestQuestionsResult, SuggestedQuestions } from '../application/questions.ts';
export type { QuestionCitation, SuggestedGap, SuggestedQuestion } from '../domain/questions.ts';
export type { GuideDraft, GuideGap } from '../application/guide.ts';
export type { Tradeoffs } from '../application/tradeoffs.ts';
export { MAX_COMPARED } from '../domain/tradeoffs.ts';
export { proposalSubjectId, questionSubjectId, REASON_CODES, SUBJECT_KINDS, VERDICTS } from '../domain/feedback.ts';
export type { FeedbackInput, ReasonCode, SubjectKind, Verdict } from '../domain/feedback.ts';
export type { Outcome } from '../domain/outcome.ts';

/**
 * One workspace's AI quality signals (AIV-P1-127): how many verdicts per prompt version, deployment, verdict and reason
 * code (`templateVersion` and `deployment` null for the rank line, which no model writes), and how many interview
 * ratings confirmed, contradicted or added to the evidence before them. Counts only.
 */
export type QualityCounts = {
  feedback: {
    templateVersion: string | null;
    deployment: string | null;
    verdict: Verdict;
    reasonCode: ReasonCode | null;
    count: number;
  }[];
  outcomes: { outcome: Outcome; count: number }[];
};

/**
 * The operator console's read of AI quality signals (AIV-P1-127, ADR-012), for `/ops` only: each call runs inside
 * withWorkspace(<that workspace>) as the app role, never across workspaces at once. Callers check the platformOperator
 * policy first.
 */
export interface QualitySignals {
  /** The workspace's verdicts given or changed, and interview outcomes recorded, at or after `since`. */
  countsFor(workspaceId: string, since: Date): Promise<QualityCounts>;
}

/**
 * Every call takes the request context from `WorkspacesContract.withWorkspace` and runs in its scoped transaction, so
 * the workspace id never comes from client input (ADR-005). Refusals throw `ForbiddenError`.
 */
export interface AssessmentContract {
  /**
   * Scores the candidate for the job from the approved rubric version and their evidence: the backed score (claims
   * count zero), "up to N if claims hold", a level per competency with its cited items, and confidence. Stores the
   * result when it differs from the latest and audits every stored result (`score.changed`). Rejects, advances and sends
   * nothing (AGENTS.md 1.5). Admins and recruiters. Throws `RangeError` for a link level outside 0–5.
   */
  assessCandidate(ctx: WorkspaceContext, input: AssessCandidateInput): Promise<StoredAssessment>;
  /** The latest assessment of the candidate for the job, or null. Admins and recruiters; hiring owners and interviewers on a granted job the candidate applied to. */
  getLatestAssessment(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<StoredAssessment | null>;
  /**
   * Every change of the candidate's score for the job, newest first (AIV-P1-046), read back from the `score.changed`
   * audit log: "Evidence assessed" for each stored result (the backed score before, null on the first, and after), and
   * one step per applied interview with each rated competency's strength before and after and the person's note.
   * Another job's entries about the same person are left out. Empty with no result. Writes nothing. Access as
   * `getLatestAssessment`.
   */
  scoreHistory(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<HistoryStep[]>;
  /**
   * The competency ids a Round 1 interview should investigate (AIV-P1-114): the gaps of the candidate's latest result
   * on the job's approved rubric version (`selectGaps`: proven below the need, or resting on a claim), heaviest first,
   * at most 4; none without such a result. Writes nothing. Access as `getLatestAssessment`.
   */
  interviewGaps(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<string[]>;
  /**
   * The job's ranking (AIV-P1-031): `awaiting_rubric` until a rubric version is approved; then each candidate's latest
   * result on the approved version, by backed score, then upper bound, then earliest first assessment, ranked from 1.
   * A candidate not yet assessed on that version is not listed. It orders attention only; it rejects and hides nobody
   * (AGENTS.md 1.5). `candidate.view` on the job: admins and recruiters, hiring owners and interviewers on a granted job
   * only; a job the context cannot see throws `ForbiddenError`.
   */
  listRanking(ctx: WorkspaceContext, jobId: string): Promise<JobRanking>;
  /**
   * `listRanking` for each of `jobIds` the context may see, keyed by job id, from one read of their results (My desk,
   * AIV-P1-266). A job outside the context's job scope, or not in the workspace, is left out: nothing of it is read or
   * returned. Unlike `listRanking`, rows are not filtered by current applicants; the caller joins the applications it
   * reads. `candidate.view` on each job. Writes nothing; it rejects and hides nobody (AGENTS.md 1.5).
   */
  listRankings(ctx: WorkspaceContext, jobIds: readonly string[]): Promise<Record<string, JobRanking>>;
  /**
   * The application's first pass (AIV-P1-020), as the worker stored it on the candidate's newest result on the job's
   * approved rubric version: how many of the job's must-haves (its mandatory competencies, heaviest first, at most 3)
   * Medium or Strong inspectable work backs (a claim counts zero, Supporting never backs one), each must-have's items,
   * the suggested next step, and "What it rests on" (the model's line citing evidence items by id with their exact
   * quotes, `cv_only` for "CV only. Every must-have rests on a claim.", or null for "Summary not available yet").
   * `awaiting_rubric` until a rubric version is approved ("Waiting for rubric approval"), `pending` until the worker
   * ran. Writes nothing; it rejects, advances and contacts nobody (AGENTS.md 1.5). `candidate.view` on the job, as
   * `getLatestAssessment`; a job the context cannot see throws `ForbiddenError`.
   */
  getFirstPass(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<FirstPassView>;
  /**
   * The job's evidence by competency (AIV-P1-105): `listRanking`'s rows in its order, each with one strength word per
   * competency of the candidate's result on the approved version (`cellStrength`): the strongest cited item resting on
   * inspectable work, `claim` when only claims or work awaiting its authorship check are cited (it counts zero,
   * AGENTS.md 1.6), null when nothing is cited. `awaiting_rubric` until a version is approved. `evidence.matrix` on the
   * job: admins and recruiters, hiring owners on a granted job; interviewers and a job the context cannot see throw
   * `ForbiddenError`. Writes nothing.
   */
  evidenceByCompetency(ctx: WorkspaceContext, jobId: string): Promise<JobEvidence>;
  /**
   * `getFirstPass` for every candidate of the job with a first pass on its approved rubric version, for the Inbox
   * (AIV-P1-021): `awaiting_rubric` until one is approved. A candidate the worker has not reached is not listed. Writes
   * nothing. `candidate.view` on the job; a job the context cannot see throws `ForbiddenError`.
   */
  listFirstPasses(ctx: WorkspaceContext, jobId: string): Promise<JobFirstPasses>;
  /**
   * How many candidates `listRanking` lists for each job (AIV-P1-099): the candidates with a result on the job's approved
   * rubric version who still apply to it (a person merged into another leaves with their application, AIV-P1-018), 0
   * while none is approved. Job ids and counts only. `candidate.view` on every
   * job; a job the context cannot see throws `ForbiddenError`.
   */
  countAssessed(ctx: WorkspaceContext, jobIds: readonly string[]): Promise<Record<string, number>>;
  /**
   * Deletes every assessment result of the workspace, with its cached explanations, suggested questions and
   * interview-based changes, for the demo seed's reset (AIV-P2-089); the workspaces purge follows in the same `ctx.tx`
   * and its `workspace.purged` audit entry covers these deletes. Admins. Throws `ForbiddenError`, deleting nothing,
   * unless the workspace is flagged synthetic.
   */
  purgeSyntheticAssessments(ctx: WorkspaceContext): Promise<void>;
  /**
   * Why the candidate ranks where they do (AIV-P1-033): up to three statements on the latest snapshot, each citing a
   * snapshot fact or an evidence item, with every number filled from the snapshot and none written by the model. A
   * statement with no citation is dropped; when the model is unavailable or its answer is rejected, a template from the
   * same facts is returned with `source: 'template'` ("Summary generated without AI"). Cached per snapshot. Null with
   * no snapshot, or one not on the approved rubric version. `candidate.view` on the job, as `getLatestAssessment`: admins and recruiters, hiring owners and
   * interviewers on a granted job only. It rejects, advances and contacts nobody (AGENTS.md 1.5).
   */
  explainRanking(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<RankingExplanation | null>;
  /**
   * What an interviewer's ratings would do (AIV-P1-117): strength and proven level before and after per rated competency,
   * and the backed score and upper bound, from the same scoring as `assessCandidate`. Not shown weakens the competency's
   * present evidence to Claim only, except work a second source checked; Partly shown changes nothing; Clearly shown and
   * Strongly shown both add the interview as Medium evidence at the level the job needs, scored like submitted work and
   * labelled the interviewer's word: never Strong, never verified, never a second independent source. A rating that
   * moves nothing now is listed with why (`noChange`). Writes nothing. `candidate.view` on the snapshot's job. Throws
   * `ForbiddenError` for a snapshot of another workspace or none; `ScoreChangeError` `stale` (not the latest snapshot),
   * `not_yet_scored` (evidence the snapshot has not scored), `source_not_found` (no interview of this candidate and job
   * the context can see), `interview_not_held`, `competency_not_in_interview`, `competency_not_in_rubric`; a zod error
   * for a malformed input.
   */
  previewScoreChange(ctx: WorkspaceContext, input: ScoreChangeInput): Promise<ScoreChangePreview>;
  /**
   * Applies a preview a person confirmed, in the caller's transaction: every listed rating stored under its interview
   * (replacing that interview's earlier rating of the competency) so every later assessment on the same rubric version
   * applies it, a new snapshot citing the interview when the score or its citations change, and one `score.changed`
   * audit entry per rating (actor, time, reason, rating, before and after, equal when nothing moved) as the last
   * statements. `stale`, storing nothing, unless `previewId` is what `previewScoreChange` returns now. The same
   * `idempotencyKey` again returns the snapshot of the first time and writes nothing; with another candidate, preview
   * or reason it is `idempotency_conflict`. Only Partly shown ratings that change nothing store nothing. No stage or
   * contact changes. `scorecard.submit` on the snapshot's job; refusals as `previewScoreChange`.
   */
  applyScoreChange(ctx: WorkspaceContext, input: ApplyScoreChangeInput): Promise<StoredAssessment>;
  /**
   * The suggested interview questions stored for the candidate's latest snapshot (AIV-P1-113), read only: no model is
   * called and nothing is written. `no_gaps` when nothing needs live verification, `not_suggested` when there are gaps
   * and nobody asked yet, `suggested` with the stored gaps (each a competency id and its questions, every question
   * citing an evidence item by id, or the rubric line with `itemId` null), `stale` when the evidence has changed the
   * snapshot since they were made. Null with no snapshot, or one not on the approved rubric version. `candidate.view`
   * on the job, as `getLatestAssessment`.
   */
  getSuggestedQuestions(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<SuggestedQuestions | null>;
  /**
   * Two or three open, job-specific questions for each evidence gap of the latest snapshot, each citing the gap's
   * evidence, with what a strong and a weak answer show: one model call, on demand, stored for that snapshot. A gap
   * is a competency proven below the job's need or resting on a claim, heaviest first, at most 4. Asking again on the
   * same snapshot returns the stored set and calls no model; `no_gaps` calls none either. `budget_exceeded` when the
   * workspace's daily AI budget is spent (no request made), `failed` when the model is unavailable or its answer is
   * rejected twice; neither stores anything. Null as `getSuggestedQuestions`. Guidance for a person: it changes no
   * score, stage or rank, and is not audited (AGENTS.md 1.5). `candidate.view` on the job, checked in the read step and
   * again in the store step: each runs in its own `inWorkspace` transaction, and the model is asked between them with
   * none open (AIV-P1-169).
   */
  suggestInterviewQuestions(
    inWorkspace: InWorkspace,
    candidateId: string,
    jobId: string,
  ): Promise<SuggestQuestionsResult | null>;
  /**
   * "The trade-offs" between 2 to `MAX_COMPARED` candidates of one job (AIV-P1-047): one model call, on demand, that
   * picks one to three statements per candidate, in the order asked. No word of a statement is the model's: each is a
   * fact of the candidate's snapshot written from the compared snapshots ("is the only one compared with independently
   * checked work on …", `itemId` null) or an excerpt of their cited work, whole, citing that evidence item by id.
   * `unavailable` when the model cannot be asked (no AI, the daily budget spent), its answer is rejected (off the
   * schema, citing another candidate's source, leaving a candidate out) or nothing is picked for one candidate. Null
   * unless every candidate is a different person with a snapshot on the approved rubric version. Stores nothing; it
   * ranks, rejects, advances and contacts nobody (AGENTS.md 1.5). `candidate.view` on the job for every candidate.
   */
  compareTradeoffs(ctx: WorkspaceContext, jobId: string, candidateIds: readonly string[]): Promise<Tradeoffs | null>;
  /**
   * A member's verdict on one AI output (AIV-P1-126): the rank line or ranking explanation of a snapshot, one suggested
   * question (`questionSubjectId`) or one meeting-summary proposal (`proposalSubjectId`), as helpful, not helpful or
   * corrected; the last two always with a reason code, "helpful" never. One row per member and subject (a second verdict
   * replaces the first) with the subject's prompt version and deployment, and an `ai_feedback.recorded` audit entry
   * each time, last. Changes no score, rank, stage, explanation or question. `ai_feedback.record` on the subject's job:
   * admins and recruiters, hiring owners granted the job. Throws `ForbiddenError`, recording nothing, for anyone else
   * or a subject the workspace does not have; a zod error for a malformed input.
   */
  recordAiFeedback(ctx: WorkspaceContext, input: FeedbackInput): Promise<{ feedbackId: string }>;
}
