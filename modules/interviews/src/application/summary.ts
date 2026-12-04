// A pasted meeting summary or call transcript to a filled scorecard draft (AIV-P1-115, AIV-P2-097). Submitting stores
// the text and queues the analysis; the worker stores proposals; filling writes the ones a person ticked into the
// interviewer's draft. Nothing here changes a score, evidence or stage: the scorecard submit is the one path that
// scores an interview (AGENTS.md 1.5).
import type { Tx } from '@credalent/db';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import { effectiveStatus, InterviewError, type Interview, type InterviewErrorCode } from '../domain/interview.ts';
import {
  scorecardRatingsSchema,
  type Rating,
  type ScorecardDraft,
  type ScorecardRatings,
} from '../domain/scorecard.ts';
import {
  budgetResetAt,
  fillDraft,
  fillNote,
  ratingOf,
  shownStatus,
  summaryTextSchema,
  toProposals,
  type MeetingSummary,
  type Proposal,
  type ProposalStatus,
  type ProposedStrength,
  type SummaryFinding,
  type SummaryStatus,
} from '../domain/summary.ts';
import { renderTranscript, transcriptVerdict, type ProposalNote } from '../domain/transcript.ts';
import { refusedByAssessment } from './decision.ts';
import { draftOpen, holdsScorecard, scorecardHolder, type Ports } from './interviews.ts';
import type { TranscriptStore } from './transcripts.ts';

/** The summaries store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type SummaryStore = {
  insert(summary: MeetingSummary): Promise<void>;
  find(workspaceId: string, summaryId: string): Promise<MeetingSummary | null>;
  /** The interview's newest summary. */
  latest(workspaceId: string, interviewId: string): Promise<MeetingSummary | null>;
  /** Moves the status only while it is one of `from`, so two analyses or two decisions cannot both apply. */
  move(
    workspaceId: string,
    summaryId: string,
    from: readonly SummaryStatus[],
    to: SummaryStatus,
    promptVersion?: string,
  ): Promise<boolean>;
  insertProposals(workspaceId: string, summaryId: string, proposals: readonly Proposal[]): Promise<void>;
  proposals(workspaceId: string, summaryId: string): Promise<Proposal[]>;
  /** Marks the summary's proposals: those for `competencyIds`, or all the others when `others`. */
  markProposals(
    workspaceId: string,
    summaryId: string,
    status: ProposalStatus,
    competencyIds: readonly string[],
    others?: boolean,
  ): Promise<void>;
};

type State = { strength: 'strong' | 'medium' | 'supporting' | 'claim' | null; provenLevel: number };

/** What the assessment's `previewScoreChange` returns, as far as this module reads it (no package dependency). */
export type ScorePreview = {
  previewId: string;
  backedScore: { from: number; to: number };
  changes: { competencyId: string; from: State; to: State; replaces: Rating | null }[];
};

type ScoreChange = { assessmentId: string; interviewId: string; changes: { competencyId: string; rating: Rating }[] };

export type SummaryPorts = Pick<
  Ports,
  'storeFor' | 'authorize' | 'jobResource' | 'isSyntheticWorkspace' | 'newId' | 'now'
> & {
  summariesFor(tx: Tx): SummaryStore;
  transcriptsFor(tx: Tx): TranscriptStore;
  /** The job's approved rubric version with what each competency means (the jobs module's unauthorised read). */
  rubric(
    tx: Tx,
    workspaceId: string,
    jobId: string,
  ): Promise<{
    id: string;
    competencies: { id: string; name: string; evidenceExpected: string; levelNeeded: number }[];
  } | null>;
  /** Writes `MeetingSummarySubmitted.v1` to the outbox in `tx`, so it commits only with the summary. */
  publishSubmitted(tx: Tx, summary: MeetingSummary): Promise<void>;
  /** Where the text holds content aimed at an AI or a reviewer (`detectUnusualContent` of `@credalent/ai`). */
  unusualSpans(text: string): { start: number; end: number }[];
};

/** The assessment and evidence commands a decision ends in; the app's composition root wires them. */
export type DecisionPorts = {
  latestAssessment(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<{ id: string } | null>;
  previewScoreChange(ctx: WorkspaceContext, input: ScoreChange): Promise<ScorePreview>;
  /**
   * The assessment's `applyScoreChange`: its audit entries are the transaction's last statements (AGENTS.md 3.6). The
   * snapshot it leaves the candidate with.
   */
  applyScoreChange(
    ctx: WorkspaceContext,
    input: ScoreChange & {
      previewId: string;
      reason: string;
      reasons: Record<string, string>;
      idempotencyKey: string;
      writeUpItemIds: string[];
    },
  ): Promise<{ id: string }>;
  /** The evidence contract's `recordInterviewSummary`. */
  recordSummaryEvidence(
    ctx: WorkspaceContext,
    input: {
      candidateId: string;
      jobId: string;
      writtenAt: Date;
      /** `scorecard`: a submitted scorecard's notes (AIV-P2-006); a meeting summary applied before AIV-P2-097 had none. */
      from?: 'scorecard';
      items: { competencyId: string; excerpt: string; strength: ProposedStrength; level: number }[];
      synthetic: boolean;
    },
  ): Promise<{ itemIds: string[] }>;
};

export type MeetingSummaryView = {
  summaryId: string;
  status: SummaryStatus;
  unusual: boolean;
  createdAt: Date;
  proposals: Proposal[];
  /**
   * The competencies the interviewer has rated in the draft, ids only (never a rating or note): a recruiter may not
   * fill them (AIV-P2-106), and the panel says so before anything is ticked.
   */
  rated: string[];
};

const fillInput = z
  .array(z.uuid())
  .min(1)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, 'One fill per competency');

// shortcut: `to_schedule` counts as held, as the assessment's score change reads it (the pilot does not schedule).
const held = (interview: Interview, now: Date) => !['scheduled', 'cancelled'].includes(effectiveStatus(interview, now));

const PENDING: readonly SummaryStatus[] = ['analysing', 'waiting', 'proposed'];

/** The competencies rated in a draft, ids only. */
const ratedIn = (draft: ScorecardDraft | null) =>
  draft?.competencies.filter((c) => c.rating).map((c) => c.competencyId) ?? [];

export function summaryUseCases(ports: SummaryPorts & DecisionPorts) {
  const { storeFor, summariesFor, now } = ports;

  // SAFETY: a summary fills the interviewer's draft, so who holds the scorecard acts on it (its interviewer or a
  // workspace admin), and recruiters on the job, who look after summaries for the interviewers (owner decision, 30 Nov
  // 2026, AIV-P2-106); a hiring owner who is not its interviewer, and any other interviewer, is refused.
  const summaryHolder = (ctx: WorkspaceContext, interviewId: string) => scorecardHolder(ports, ctx, interviewId, true);

  const unusual = (text: string) => ports.unusualSpans(text).length > 0;

  /** Stores the summary to analyse and writes `MeetingSummarySubmitted.v1`: a pasted text, or a stored transcript. */
  async function submit(
    ctx: WorkspaceContext,
    interviewId: string,
    source: Pick<MeetingSummary, 'text' | 'transcriptId' | 'unusual'>,
  ): Promise<{ summaryId: string }> {
    const interview = await summaryHolder(ctx, interviewId);
    draftOpen(interview);
    if (!held(interview, now())) throw new InterviewError('interview_not_held');
    const store = summariesFor(ctx.tx);
    const earlier = await store.latest(ctx.workspaceId, interviewId);
    if (earlier && PENDING.includes(shownStatus(earlier, now()))) throw new InterviewError('summary_pending');
    // A stalled analysis ends here, so its message, should it ever run, finds it no longer analysing and stores nothing.
    // One that landed since it was read has proposals waiting: this summary waits for them too.
    if (earlier?.status === 'analysing' && !(await store.move(ctx.workspaceId, earlier.id, ['analysing'], 'failed')))
      throw new InterviewError('summary_pending');
    const summary: MeetingSummary = {
      id: ports.newId(),
      workspaceId: ctx.workspaceId,
      interviewId,
      authorUserId: ctx.userId,
      ...source,
      status: 'analysing',
      promptVersion: null,
      createdAt: now(),
    };
    await store.insert(summary);
    await ports.publishSubmitted(ctx.tx, summary);
    return { summaryId: summary.id };
  }

  async function proposed(ctx: WorkspaceContext, summaryId: string) {
    const summary = await summariesFor(ctx.tx).find(ctx.workspaceId, summaryId);
    if (!summary) throw new InterviewError('summary_not_found');
    const interview = await summaryHolder(ctx, summary.interviewId);
    if (summary.status !== 'proposed') throw new InterviewError('summary_decided');
    return { interview, proposals: await summariesFor(ctx.tx).proposals(ctx.workspaceId, summaryId) };
  }

  return {
    async previewScorecardRatings(
      ctx: WorkspaceContext,
      interviewId: string,
      raw: ScorecardRatings,
    ): Promise<ScorePreview> {
      const changes = scorecardRatingsSchema.parse(raw);
      const interview = await scorecardHolder(ports, ctx, interviewId);
      const latest = await ports.latestAssessment(ctx, interview.candidateId, interview.jobId);
      if (!latest) throw new InterviewError('not_assessed');
      try {
        return await ports.previewScoreChange(ctx, { assessmentId: latest.id, interviewId: interview.id, changes });
      } catch (error) {
        if (refusedByAssessment(error)) throw new InterviewError('preview_changed');
        throw error;
      }
    },

    async submitMeetingSummary(
      ctx: WorkspaceContext,
      interviewId: string,
      raw: string,
    ): Promise<{ summaryId: string }> {
      const text = summaryTextSchema.safeParse(raw);
      if (!text.success) throw new InterviewError(text.error.issues[0]?.message as InterviewErrorCode);
      return submit(ctx, interviewId, { text: text.data, transcriptId: null, unusual: unusual(text.data) });
    },

    async submitTranscriptSummary(ctx: WorkspaceContext, interviewId: string): Promise<{ summaryId: string }> {
      // SAFETY: who may read the transcript asks for its analysis: its interviewer or an admin, never a recruiter.
      await scorecardHolder(ports, ctx, interviewId);
      const transcripts = ports.transcriptsFor(ctx.tx);
      const transcript = await transcripts.latest(ctx.workspaceId, interviewId);
      if (!transcript) throw new InterviewError('transcript_not_found');
      if (transcript.purgedAt) throw new InterviewError('transcript_purged');
      const { text } = renderTranscript(await transcripts.lines(ctx.workspaceId, transcript.id));
      return submit(ctx, interviewId, { text: null, transcriptId: transcript.id, unusual: unusual(text) });
    },

    async getMeetingSummary(
      ctx: WorkspaceContext,
      interviewId: string,
    ): Promise<{ summary: MeetingSummaryView | null } | null> {
      // Null, not a throw, for an interview that is not found, a member who may not act on its summary, or a scorecard
      // already submitted or cancelled, which takes no fill.
      const interview = await summaryHolder(ctx, interviewId)
        .then((found) => (draftOpen(found), found))
        .catch((error: unknown) => {
          if (error instanceof InterviewError || error instanceof ForbiddenError) return null;
          throw error;
        });
      if (!interview) return null;
      const store = summariesFor(ctx.tx);
      const summary = await store.latest(ctx.workspaceId, interviewId);
      if (!summary) return { summary: null };
      return {
        summary: {
          summaryId: summary.id,
          status: shownStatus(summary, now()),
          unusual: summary.unusual,
          createdAt: summary.createdAt,
          proposals: await store.proposals(ctx.workspaceId, summary.id),
          rated: ratedIn(await storeFor(ctx.tx).findDraft(ctx.workspaceId, interviewId)),
        },
      };
    },

    async proposalSubject(ctx: WorkspaceContext, summaryId: string, competencyId: string) {
      const summary = await summariesFor(ctx.tx).find(ctx.workspaceId, summaryId);
      if (!summary) return null;
      const proposals = await summariesFor(ctx.tx).proposals(ctx.workspaceId, summaryId);
      const interview = await storeFor(ctx.tx).find(ctx.workspaceId, summary.interviewId);
      if (!interview || !proposals.some((p) => p.competencyId === competencyId)) return null;
      return { candidateId: interview.candidateId, jobId: interview.jobId, promptVersion: summary.promptVersion };
    },

    async fillScorecardFromSummary(
      ctx: WorkspaceContext,
      summaryId: string,
      competencyIds: readonly string[],
    ): Promise<ScorecardDraft | null> {
      const asked = fillInput.parse(competencyIds);
      const { interview, proposals } = await proposed(ctx, summaryId);
      draftOpen(interview);
      const drafts = storeFor(ctx.tx);
      const stored = await drafts.findDraft(ctx.workspaceId, interview.id);
      const holds = holdsScorecard(ctx, interview);
      // SAFETY: a recruiter never replaces what the interviewer rated: asking to is refused before anything is written,
      // so the preview the recruiter confirmed is exactly what is filled (AIV-P2-106).
      const rated = new Set(ratedIn(stored));
      if (!holds && asked.some((id) => rated.has(id))) throw new InterviewError('competency_rated');
      // shortcut: the interviewer's page open meanwhile autosaves its older copy over a recruiter's fill (the draft is
      // last-write-wins); add a draft revision to saveScorecardDraft if interviewers report lost fills.
      const fills = asked.map((competencyId) => {
        const proposal = proposals.find((p) => p.competencyId === competencyId);
        const rating = proposal && ratingOf(proposal.finding);
        if (!rating || !proposal.excerpt || !interview.competencyIds.includes(competencyId))
          throw new InterviewError('proposal_not_found');
        return { competencyId, rating, note: fillNote(proposal.excerpt, proposal.excerptAtMs) };
      });
      const store = summariesFor(ctx.tx);
      // Decided once: a second fill, or a decline racing this one, finds the summary no longer `proposed`.
      if (!(await store.move(ctx.workspaceId, summaryId, ['proposed'], 'filled')))
        throw new InterviewError('summary_decided');
      await store.markProposals(ctx.workspaceId, summaryId, 'applied', asked);
      await store.markProposals(ctx.workspaceId, summaryId, 'declined', asked, true);
      const draft = fillDraft(interview.competencyIds, stored, fills);
      await drafts.saveDraft({
        ...draft,
        workspaceId: ctx.workspaceId,
        interviewId: interview.id,
        updatedBy: ctx.userId,
        updatedAt: now(),
      });
      // SAFETY: the draft is its interviewer's unsubmitted word: only who holds the scorecard gets it back (AIV-P2-106).
      return holds ? draft : null;
    },

    async declineSummaryProposals(ctx: WorkspaceContext, summaryId: string): Promise<void> {
      await proposed(ctx, summaryId);
      const store = summariesFor(ctx.tx);
      if (!(await store.move(ctx.workspaceId, summaryId, ['proposed'], 'declined')))
        throw new InterviewError('summary_decided');
      await store.markProposals(ctx.workspaceId, summaryId, 'declined', [], true);
    },
  };
}

/** The model call's answer, checked by `@credalent/ai`: each finding's competency label and its excerpt's span. */
type MapSummaryAnswer = {
  findings: {
    competencyId: string;
    finding: SummaryFinding['finding'];
    reason: string;
    citations: { quote: string; start: number; end: number }[];
  }[];
};

export type AnalysisPorts = Pick<
  SummaryPorts,
  'storeFor' | 'summariesFor' | 'transcriptsFor' | 'rubric' | 'unusualSpans' | 'now'
> & {
  /**
   * `interviews.mapSummary` through `@credalent/ai`, which replaces the identifiers, wraps the summary as an untrusted
   * source, charges the budget and checks every excerpt is the summary's own words. `budget_exceeded` when the
   * workspace's daily budget is spent (no request made); `failed` when the answer was rejected twice or the model is
   * unavailable; `refused` when the content filter refused the summary (AIV-P1-136). The answer holds no finding
   * resting on hearsay that names no work (AIV-P1-153): that competency stays a gap.
   */
  mapSummary(input: {
    workspaceId: string;
    /** For the log line counting dropped findings: an opaque id, never the text. */
    summaryId: string;
    competencies: { id: string; name: string; meaning: string }[];
    text: string;
    /** A stored transcript's numbered lines (`renderTranscript`), not a pasted text (AIV-P2-101). */
    transcript: boolean;
    identifiers: { names: string[]; emails: string[]; phones: string[]; others: string[] };
  }): Promise<{ promptVersion: string; answer: MapSummaryAnswer } | 'budget_exceeded' | 'failed' | 'refused'>;
  /** The candidate's name, emails and phones (the candidates module's record), or null when there is no such person. */
  identifiersOf(
    tx: Tx,
    workspaceId: string,
    candidateId: string,
  ): Promise<{ names: string[]; emails: string[]; phones: string[] } | null>;
  /** A member's display name, to remove it from the summary before the model reads it; null when none is known. */
  memberName(userId: string): Promise<string | null>;
  /** The same message again, not before `at` (Service Bus scheduled enqueue). */
  retryAt(workspaceId: string, payload: { summaryId: string; interviewId: string }, at: Date): Promise<void>;
};

/**
 * The worker's job after `MeetingSummarySubmitted.v1`: maps the summary to the competencies its interview tests and
 * stores one proposal each. It proposes only: no score, evidence or audit entry is written here (AGENTS.md 1.5). A
 * summary already analysed, decided or gone is left as it is, so a duplicated message stores one proposal set.
 */
export async function analyseSummary(ports: AnalysisPorts, tx: Tx, workspaceId: string, summaryId: string) {
  const store = ports.summariesFor(tx);
  const summary = await store.find(workspaceId, summaryId);
  if (!summary || (summary.status !== 'analysing' && summary.status !== 'waiting')) return;
  const interview = await ports.storeFor(tx).find(workspaceId, summary.interviewId);
  if (!interview) return;
  const end = (status: SummaryStatus, promptVersion?: string) =>
    store.move(workspaceId, summaryId, ['analysing', 'waiting'], status, promptVersion);
  const rubric = await ports.rubric(tx, workspaceId, interview.jobId);
  const candidate = await ports.identifiersOf(tx, workspaceId, interview.candidateId);
  // shortcut: an interview planned on a rubric version since replaced cannot be analysed, as its scorecard cannot be
  // read (apps/web loadScorecard); read by version when the jobs contract offers it.
  const tested = interview.competencyIds.flatMap((id) => rubric?.competencies.find((c) => c.id === id) ?? []);
  if (!candidate || rubric?.id !== interview.rubricVersionId || tested.length === 0) return void (await end('failed'));
  // A stored transcript is read by line; one purged since it was submitted cannot be analysed (AIV-P2-101).
  const transcripts = ports.transcriptsFor(tx);
  const stored = summary.transcriptId ? await transcripts.find(workspaceId, summary.transcriptId) : null;
  const lines = stored && !stored.purgedAt ? await transcripts.lines(workspaceId, stored.id) : [];
  const rendered = summary.transcriptId ? renderTranscript(lines) : null;
  const text = rendered?.text ?? summary.text ?? '';
  if (!text) return void (await end('failed'));
  // Labels, so no opaque id reaches the model.
  const labelled = tested.map((c, i) => ({ id: `C${i + 1}`, name: c.name, meaning: c.evidenceExpected, real: c.id }));
  const others = await Promise.all([interview.interviewerUserId, summary.authorUserId].map(ports.memberName));
  const result = await ports.mapSummary({
    workspaceId,
    summaryId,
    competencies: labelled.map(({ real: _id, ...listed }) => listed),
    text,
    transcript: rendered !== null,
    identifiers: { ...candidate, others: others.filter((name) => name !== null) },
  });
  if (result === 'failed' || result === 'refused') return void (await end(result));
  if (result === 'budget_exceeded') {
    await end('waiting');
    return ports.retryAt(workspaceId, { summaryId, interviewId: interview.id }, budgetResetAt(ports.now()));
  }
  const notes = new Map<string, ProposalNote>();
  const findings = result.answer.findings.flatMap((f): SummaryFinding[] => {
    const real = labelled.find((c) => c.id === f.competencyId)?.real;
    const [excerpt] = f.citations;
    if (!real || !excerpt) return [];
    if (!rendered) return [{ competencyId: real, finding: f.finding, reason: f.reason, excerpt }];
    const judged = transcriptVerdict(lines, rendered.words, excerpt);
    if (judged.verdict === 'kept')
      return [{ competencyId: real, finding: f.finding, reason: f.reason, excerpt, atMs: judged.atMs }];
    if (judged.verdict !== 'dropped') notes.set(real, judged.verdict);
    return [];
  });
  const proposals = toProposals(interview.competencyIds, findings, ports.unusualSpans(text), notes);
  // Claimed first: a second analysis in flight finds the summary no longer waiting and stores nothing.
  if (await end('proposed', result.promptVersion)) await store.insertProposals(workspaceId, summaryId, proposals);
}
