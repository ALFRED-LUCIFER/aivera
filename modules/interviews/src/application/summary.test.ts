import { ForbiddenError, type Role, type WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import type { Interview } from '../domain/interview.ts';
import type { ScorecardDraft } from '../domain/scorecard.ts';
import type { MeetingSummary, Proposal } from '../domain/summary.ts';
import { renderTranscript, type Transcript, type TranscriptLine } from '../domain/transcript.ts';
import {
  analyseSummary,
  summaryUseCases,
  type AnalysisPorts,
  type DecisionPorts,
  type ScorePreview,
  type SummaryPorts,
  type SummaryStore,
} from './summary.ts';
import type { TranscriptStore } from './transcripts.ts';

// AIV-P1-115, AIV-P2-097: the meeting-summary use cases over faked ports; the database scenarios are in
// tests/integration/src/meeting-summary.test.ts. Synthetic cast and opaque ids only.
const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const AYESHA = id(1); // recruiter on the job
const LINA = id(2); // the interview's interviewer
const NOOR = id(3); // another interviewer
const HASSAN = id(4); // the job's hiring owner
const JOB = { jobId: id(10), clientId: null };
const DANIEL = id(30);
const [RETRIEVAL, COST] = [id(40), id(41)] as const;
const RUBRIC = {
  id: id(50),
  competencies: [
    { id: RETRIEVAL, name: 'Retrieval and evaluation', evidenceExpected: 'Eval sets.', levelNeeded: 4 },
    { id: COST, name: 'Cost and reliability', evidenceExpected: 'Latency and cost numbers.', levelNeeded: 2 },
  ],
};
const INTERVIEW: Interview = {
  id: id(60),
  workspaceId: 'w1',
  applicationId: id(20),
  jobId: JOB.jobId,
  candidateId: DANIEL,
  round: 1,
  roundName: null,
  roundFormat: null,
  interviewerUserId: LINA,
  scheduledAt: null,
  status: 'in_progress',
  rubricVersionId: RUBRIC.id,
  competencyIds: [RETRIEVAL, COST],
  meetingUrl: null,
  createdBy: AYESHA,
  createdAt: new Date('2026-11-20T08:00:00.000Z'),
};
const NOW = new Date('2026-11-24T09:00:00.000Z');
const TEXT = 'Daniel walked through the 200-question evaluation set he built and showed how answers were graded.';
const QUOTE = 'walked through the 200-question evaluation set he built';
const ctxAs = (role: Role, userId = AYESHA) => ({ workspaceId: 'w1', userId, role, tx: {} }) as WorkspaceContext;

const PREVIEW: ScorePreview = {
  previewId: 'p-1',
  backedScore: { from: 55, to: 71 },
  changes: [
    {
      competencyId: RETRIEVAL,
      from: { strength: 'supporting', provenLevel: 0 },
      to: { strength: 'medium', provenLevel: 4 },
      replaces: null,
    },
  ],
};

function setup(interview = INTERVIEW) {
  const summaries: MeetingSummary[] = [];
  const proposals = new Map<string, Proposal[]>();
  const calls: string[] = [];
  const store: SummaryStore = {
    insert: async (summary) => void summaries.push(summary),
    find: async (_w, summaryId) => summaries.find((s) => s.id === summaryId) ?? null,
    latest: async (_w, interviewId) => summaries.findLast((s) => s.interviewId === interviewId) ?? null,
    async move(_w, summaryId, from, to, promptVersion) {
      const summary = summaries.find((s) => s.id === summaryId);
      if (!summary || !from.includes(summary.status)) return false;
      calls.push(`status:${to}`);
      Object.assign(summary, { status: to, ...(promptVersion && { promptVersion }) });
      return true;
    },
    insertProposals: async (_w, summaryId, rows) => void proposals.set(summaryId, [...rows]),
    proposals: async (_w, summaryId) => proposals.get(summaryId) ?? [],
    async markProposals(_w, summaryId, status, ids, others = false) {
      for (const p of proposals.get(summaryId) ?? []) if (ids.includes(p.competencyId) !== others) p.status = status;
    },
  };
  // One stored transcript (AIV-P2-099) for the transcript analysis (AIV-P2-101 part B).
  const transcript = { stored: null as (Transcript & { lines: TranscriptLine[] }) | null };
  const transcripts = {
    latest: async () => transcript.stored,
    find: async () => transcript.stored,
    lines: async () => transcript.stored?.lines ?? [],
  } as unknown as TranscriptStore;
  const drafts: { draft: ScorecardDraft | null } = { draft: null };
  let next = 70;
  const clock = { now: NOW };
  const shared = {
    storeFor: () => ({
      find: async (_w: string, interviewId: string) => (interviewId === interview.id ? interview : null),
      findDraft: async () => drafts.draft,
      saveDraft: async ({ competencies, recommendation }: ScorecardDraft) => {
        calls.push('draft');
        drafts.draft = { competencies, recommendation };
      },
    }),
    summariesFor: () => store,
    transcriptsFor: () => transcripts,
    rubric: async () => RUBRIC,
    unusualSpans: () => [],
    now: () => clock.now,
  } as unknown as Pick<
    SummaryPorts,
    'storeFor' | 'summariesFor' | 'transcriptsFor' | 'rubric' | 'unusualSpans' | 'now'
  >;
  const decisions = {
    latestAssessment: vi.fn<DecisionPorts['latestAssessment']>(async () => ({ id: id(90) })),
    previewScoreChange: vi.fn<DecisionPorts['previewScoreChange']>(async () => PREVIEW),
    applyScoreChange: vi.fn<DecisionPorts['applyScoreChange']>(async () => (calls.push('apply'), { id: 'snapshot' })),
    recordSummaryEvidence: vi.fn<DecisionPorts['recordSummaryEvidence']>(async () => {
      calls.push('evidence');
      return { itemIds: [id(95)] };
    }),
  };
  const publishSubmitted = vi.fn(async () => undefined);
  const useCases = summaryUseCases({
    ...shared,
    ...decisions,
    authorize: vi.fn(async () => undefined),
    // Hassan is the job's hiring owner, so he reaches it; nobody else job-scoped is granted here but Lina and Noor.
    jobResource: async (_ctx, jobId) => (jobId === JOB.jobId ? JOB : null),
    isSyntheticWorkspace: async () => true,
    newId: () => id(next++),
    publishSubmitted,
  });
  const analysis = {
    ...shared,
    mapSummary: vi.fn<AnalysisPorts['mapSummary']>(async () => ({
      promptVersion: 'interviews.mapSummary@1',
      answer: {
        findings: [
          {
            competencyId: 'C1',
            finding: 'clearly_shown' as const,
            reason: 'Describes the evaluation set he built.',
            citations: [{ quote: QUOTE, start: TEXT.indexOf(QUOTE), end: TEXT.indexOf(QUOTE) + QUOTE.length }],
          },
        ],
      },
    })),
    identifiersOf: async () => ({ names: ['Daniel Novak'], emails: ['daniel@example.com'], phones: [] }),
    memberName: async (userId: string) => (userId === LINA ? 'Lina Panel' : 'Ayesha Perera'),
    retryAt: vi.fn<AnalysisPorts['retryAt']>(async () => undefined),
  };
  const submit = async (text = TEXT) =>
    (await useCases.submitMeetingSummary(ctxAs('interviewer', LINA), interview.id, text)).summaryId;
  const analyse = (summaryId: string) => analyseSummary(analysis, {} as never, 'w1', summaryId);
  return {
    useCases,
    analysis,
    decisions,
    publishSubmitted,
    summaries,
    proposals,
    calls,
    submit,
    analyse,
    clock,
    store,
    transcript,
    drafts,
  };
}

describe('Scenario: Analysing a summary proposes a change and applies nothing', () => {
  it('stores the summary as analysing, queues the analysis with ids only, and the analysis stores one proposal a competency', async () => {
    const s = setup();
    const summaryId = await s.submit(`  ${TEXT}\n`);
    expect(s.summaries[0]).toMatchObject({ text: TEXT, status: 'analysing', authorUserId: LINA, unusual: false });
    expect(s.publishSubmitted).toHaveBeenCalledOnce();
    await s.analyse(summaryId);
    expect(s.summaries[0]).toMatchObject({ status: 'proposed', promptVersion: 'interviews.mapSummary@1' });
    expect(s.proposals.get(summaryId)?.map((p) => [p.competencyId, p.finding, p.proposedStrength, p.excerpt])).toEqual([
      [RETRIEVAL, 'clearly_shown', 'medium', QUOTE],
      [COST, 'not_mentioned', null, null],
    ]);
    // Nothing of the assessment or the evidence was touched: a proposal is not a change.
    for (const port of Object.values(s.decisions)) expect(port).not.toHaveBeenCalled();
  });

  it('reading the proposals reads no assessment and never the text', async () => {
    const s = setup();
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    const read = await s.useCases.getMeetingSummary(ctxAs('interviewer', LINA), INTERVIEW.id);
    expect(read?.summary?.proposals.map((p) => [p.competencyId, p.finding, p.excerpt])).toEqual([
      [RETRIEVAL, 'clearly_shown', QUOTE],
      [COST, 'not_mentioned', null],
    ]);
    for (const port of Object.values(s.decisions)) expect(port).not.toHaveBeenCalled();
    // The summary's own text never comes back in the view.
    expect(JSON.stringify(read)).not.toContain('showed how answers were graded');
  });

  it('a duplicated message stores one proposal set', async () => {
    const s = setup();
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    await s.analyse(summaryId);
    expect(s.analysis.mapSummary).toHaveBeenCalledOnce();
  });

  it("the model is given labels for the competencies, and the candidate's and the interviewer's names to replace", async () => {
    const s = setup();
    // Pasted by an admin, so the author's name differs from the interviewer's.
    const { summaryId } = await s.useCases.submitMeetingSummary(ctxAs('admin'), INTERVIEW.id, TEXT);
    await s.analyse(summaryId);
    expect(s.analysis.mapSummary).toHaveBeenCalledWith({
      workspaceId: 'w1',
      summaryId,
      competencies: [
        { id: 'C1', name: 'Retrieval and evaluation', meaning: 'Eval sets.' },
        { id: 'C2', name: 'Cost and reliability', meaning: 'Latency and cost numbers.' },
      ],
      text: TEXT,
      transcript: false,
      identifiers: {
        names: ['Daniel Novak'],
        emails: ['daniel@example.com'],
        phones: [],
        others: ['Lina Panel', 'Ayesha Perera'],
      },
    });
  });
});

describe('Scenario Outline: Input limits and failures', () => {
  it.each([
    ['', 'summary_empty'],
    ['a'.repeat(60_001), 'summary_too_long'],
  ])('refuses the text and stores nothing: %#', async (text, code) => {
    const s = setup();
    await expect(s.submit(text)).rejects.toMatchObject({ code });
    expect(s.summaries).toEqual([]);
  });

  it("the workspace's daily AI budget is used up: the summary waits, saved, for 00:05 UTC tomorrow", async () => {
    const s = setup();
    s.analysis.mapSummary.mockResolvedValueOnce('budget_exceeded');
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    expect(s.summaries[0]?.status).toBe('waiting');
    expect(s.analysis.retryAt).toHaveBeenCalledWith(
      'w1',
      { summaryId, interviewId: INTERVIEW.id },
      new Date('2026-11-25T00:05:00.000Z'),
    );
    await s.analyse(summaryId);
    expect(s.summaries[0]?.status).toBe('proposed');
  });

  it("the model's output is rejected twice: the summary could not be analysed, and nothing is proposed", async () => {
    const s = setup();
    s.analysis.mapSummary.mockResolvedValueOnce('failed');
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    expect(s.summaries[0]?.status).toBe('failed');
    expect(s.proposals.get(summaryId)).toBeUndefined();
    // A failed summary does not block pasting it again.
    await expect(s.submit()).resolves.toBeTypeOf('string');
  });

  it('a second summary waits until the first fills the scorecard or is declined', async () => {
    const s = setup();
    await s.submit();
    await expect(s.submit()).rejects.toMatchObject({ code: 'summary_pending' });
  });

  // SAFETY: mutation check: `shownStatus` returned the stored status (no bound) -> this test failed (still `analysing`
  // past the bound)
  it('an analysis that never finished (dead-lettered) reads failed after 15 minutes, and a new summary may be pasted', async () => {
    const s = setup();
    const stalled = await s.submit();
    s.clock.now = new Date(NOW.getTime() + 15 * 60_000);
    expect((await s.useCases.getMeetingSummary(ctxAs('interviewer', LINA), INTERVIEW.id))?.summary?.status).toBe(
      'analysing',
    );
    s.clock.now = new Date(NOW.getTime() + 15 * 60_000 + 1);
    expect((await s.useCases.getMeetingSummary(ctxAs('interviewer', LINA), INTERVIEW.id))?.summary?.status).toBe(
      'failed',
    );
    const next = await s.submit();
    expect(s.summaries.map((x) => [x.id, x.status])).toEqual([
      [stalled, 'failed'],
      [next, 'analysing'],
    ]);
    // Its message, should it run after all, stores nothing for the stalled summary.
    await s.analyse(stalled);
    expect(s.proposals.get(stalled)).toBeUndefined();
  });

  // SAFETY: mutation check: ignored the result of ending the stalled analysis -> this test failed (a second summary stored)
  it('a late analysis that lands while a new summary is pasted keeps its proposals, and the new summary waits', async () => {
    const s = setup();
    const late = await s.submit();
    s.clock.now = new Date(NOW.getTime() + 15 * 60_000 + 1);
    const { latest } = s.store;
    // The submit reads the stalled summary; the late analysis commits its proposals before the submit ends it.
    s.store.latest = async (...args) => {
      const read = await latest(...args);
      const copy = read && { ...read };
      await s.analyse(late);
      return copy;
    };
    await expect(s.submit()).rejects.toMatchObject({ code: 'summary_pending' });
    expect(s.summaries.map((x) => [x.id, x.status])).toEqual([[late, 'proposed']]);
    expect(s.proposals.get(late)).toHaveLength(2);
  });
});

describe('Scenario: Filling the scorecard from the summary (AIV-P2-097)', () => {
  // SAFETY: mutation check: fillScorecardFromSummary called ports.applyScoreChange after saving the draft -> this test
  // failed (a decision port was called)
  it('writes the ticked rating and the quoted excerpt into the draft, keeps the rest, and scores nothing', async () => {
    const s = setup();
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    const question = { text: 'How did you grade it?', mark: null };
    s.drafts.draft = {
      competencies: [{ competencyId: COST, rating: 'partly_shown', note: 'My note.', questions: [question] }],
      recommendation: 'more_evidence',
    };
    const filled = await s.useCases.fillScorecardFromSummary(ctxAs('interviewer', LINA), summaryId, [RETRIEVAL]);
    expect(filled).toEqual({
      competencies: [
        { competencyId: RETRIEVAL, rating: 'clearly_shown', note: `“${QUOTE}”`, questions: [] },
        { competencyId: COST, rating: 'partly_shown', note: 'My note.', questions: [question] },
      ],
      recommendation: 'more_evidence',
    });
    expect(s.drafts.draft).toEqual(filled);
    expect(s.calls.slice(-2)).toEqual(['status:filled', 'draft']);
    expect(s.proposals.get(summaryId)?.map((p) => p.status)).toEqual(['applied', 'declined']);
    // A draft only: no score, evidence or assessment read; the scorecard submit is what scores (AGENTS.md 1.5).
    for (const port of Object.values(s.decisions)) expect(port).not.toHaveBeenCalled();
    // Fills once.
    await expect(
      s.useCases.fillScorecardFromSummary(ctxAs('interviewer', LINA), summaryId, [RETRIEVAL]),
    ).rejects.toMatchObject({ code: 'summary_decided' });
  });

  it('refuses a competency the summary does not cover, and a submitted or cancelled scorecard, writing nothing', async () => {
    const s = setup();
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    const lina = ctxAs('interviewer', LINA);
    await expect(s.useCases.fillScorecardFromSummary(lina, summaryId, [COST])).rejects.toMatchObject({
      code: 'proposal_not_found',
    });
    await expect(s.useCases.fillScorecardFromSummary(lina, summaryId, [])).rejects.toThrow();
    expect(s.drafts.draft).toBeNull();
    expect(s.summaries[0]?.status).toBe('proposed');
    for (const [status, code] of [
      ['completed', 'scorecard_submitted'],
      ['cancelled', 'scorecard_closed'],
    ] as const) {
      const interview = { ...INTERVIEW };
      const closed = setup(interview);
      const closedId = await closed.submit();
      await closed.analyse(closedId);
      interview.status = status;
      await expect(closed.useCases.fillScorecardFromSummary(lina, closedId, [RETRIEVAL])).rejects.toMatchObject({
        code,
      });
      expect(closed.drafts.draft).toBeNull();
    }
  });
});

describe('Scenario: Declining applies nothing', () => {
  it('marks the summary and its proposals declined and touches neither the assessment nor the evidence', async () => {
    const s = setup();
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    await s.useCases.declineSummaryProposals(ctxAs('interviewer', LINA), summaryId);
    expect(s.summaries[0]?.status).toBe('declined');
    expect(s.proposals.get(summaryId)?.map((p) => p.status)).toEqual(['declined', 'declined']);
    for (const port of Object.values(s.decisions)) expect(port).not.toHaveBeenCalled();
    expect(s.summaries[0]?.text).toBe(TEXT);
  });
});

describe('Scenario Outline: Only who holds the scorecard pastes, fills or declines', () => {
  // SAFETY: mutation check: removed the holdsScorecard check from scorecardHolder -> the refusals below failed (a
  // summary stored and a draft filled)
  it.each([
    ['an interviewer not assigned to this interview', 'interviewer', NOOR],
    ['a hiring owner who is not its interviewer', 'hiring_owner', HASSAN],
  ] as const)('%s is refused, and nothing is stored or filled', async (_who, role, userId) => {
    const s = setup();
    const ctx = ctxAs(role, userId);
    await expect(s.useCases.submitMeetingSummary(ctx, INTERVIEW.id, TEXT)).rejects.toBeInstanceOf(ForbiddenError);
    expect(s.summaries).toEqual([]);
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    await expect(s.useCases.fillScorecardFromSummary(ctx, summaryId, [RETRIEVAL])).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(s.useCases.declineSummaryProposals(ctx, summaryId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(s.useCases.getMeetingSummary(ctx, INTERVIEW.id)).resolves.toBeNull();
    expect(s.summaries[0]?.status).toBe('proposed');
    expect(s.drafts.draft).toBeNull();
  });

  // Owner decision, 30 Nov 2026 (AIV-P2-106): recruiters look after the summary for the interviewer.
  // SAFETY: mutation check: let every role past scorecardHolder's holder check -> the hiring owner's and the other
  // interviewer's refusals above failed
  it('a recruiter on the job pastes, reads, fills and declines it, gets no draft back, and never the scorecard', async () => {
    const s = setup();
    const ctx = ctxAs('recruiter', AYESHA);
    const summaryId = (await s.useCases.submitMeetingSummary(ctx, INTERVIEW.id, TEXT)).summaryId;
    await s.analyse(summaryId);
    expect((await s.useCases.getMeetingSummary(ctx, INTERVIEW.id))?.summary).toMatchObject({
      status: 'proposed',
      rated: [],
    });
    // SAFETY: mutation check: returned the draft to everyone -> this test failed (the recruiter got Lina's draft)
    await expect(s.useCases.fillScorecardFromSummary(ctx, summaryId, [RETRIEVAL])).resolves.toBeNull();
    expect(s.drafts.draft?.competencies).toContainEqual({
      competencyId: RETRIEVAL,
      rating: 'clearly_shown',
      note: `“${QUOTE}”`,
      questions: [],
    });
    await expect(
      s.useCases.previewScorecardRatings(ctx, INTERVIEW.id, [{ competencyId: RETRIEVAL, rating: 'strongly_shown' }]),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const again = setup();
    const next = await again.submit();
    await again.analyse(next);
    await again.useCases.declineSummaryProposals(ctx, next);
    expect(again.summaries[0]?.status).toBe('declined');
  });

  // SAFETY: mutation check: dropped the `competency_rated` refusal from fillScorecardFromSummary -> this test failed
  // (Lina's rating replaced)
  it('a recruiter may not fill what the interviewer rated: refused, nothing written, and the panel knows it first', async () => {
    const s = setup();
    const summaryId = await s.submit();
    await s.analyse(summaryId);
    const own = { competencyId: RETRIEVAL, rating: 'partly_shown' as const, note: "Lina's note.", questions: [] };
    s.drafts.draft = { competencies: [own], recommendation: null };
    const ctx = ctxAs('recruiter', AYESHA);
    // Ids only: never the interviewer's rating or note.
    expect((await s.useCases.getMeetingSummary(ctx, INTERVIEW.id))?.summary?.rated).toEqual([RETRIEVAL]);
    await expect(s.useCases.fillScorecardFromSummary(ctx, summaryId, [RETRIEVAL])).rejects.toMatchObject({
      code: 'competency_rated',
    });
    expect(s.drafts.draft).toEqual({ competencies: [own], recommendation: null });
    expect(s.summaries[0]?.status).toBe('proposed');
  });

  it('a scorecard already submitted or cancelled shows no summary to act on', async () => {
    for (const status of ['completed', 'cancelled'] as const) {
      const s = setup({ ...INTERVIEW, status });
      expect(await s.useCases.getMeetingSummary(ctxAs('interviewer', LINA), INTERVIEW.id)).toBeNull();
    }
  });

  it('the assigned interviewer and an admin may; an interview or summary the workspace does not have is not found', async () => {
    const s = setup();
    await expect(s.useCases.submitMeetingSummary(ctxAs('admin'), INTERVIEW.id, TEXT)).resolves.toBeDefined();
    await expect(s.useCases.submitMeetingSummary(ctxAs('admin'), id(999), TEXT)).rejects.toMatchObject({
      code: 'interview_not_found',
    });
    await expect(s.useCases.getMeetingSummary(ctxAs('admin'), id(999))).resolves.toBeNull();
    await expect(
      s.useCases.fillScorecardFromSummary(ctxAs('interviewer', LINA), id(998), [RETRIEVAL]),
    ).rejects.toMatchObject({ code: 'summary_not_found' });
  });

  it('an interview still scheduled takes no summary, nor a cancelled one', async () => {
    const scheduled = setup({ ...INTERVIEW, status: 'scheduled', scheduledAt: new Date('2026-12-01T09:00:00.000Z') });
    await expect(scheduled.submit()).rejects.toMatchObject({ code: 'interview_not_held' });
    const cancelled = setup({ ...INTERVIEW, status: 'cancelled' });
    await expect(cancelled.submit()).rejects.toMatchObject({ code: 'scorecard_closed' });
  });
});

// AIV-P2-005: the scorecard's live preview, the assessment's own preview of the ratings on the latest snapshot.
describe('previewScorecardRatings', () => {
  const ratings = [{ competencyId: RETRIEVAL, rating: 'strongly_shown' as const }];

  // SAFETY: mutation check: called ports.applyScoreChange after the preview in previewScorecardRatings -> this test failed (apply called)
  it('the interviewer and an admin preview the latest snapshot, and nothing is stored, applied or published', async () => {
    for (const ctx of [ctxAs('interviewer', LINA), ctxAs('admin')]) {
      const s = setup();
      await expect(s.useCases.previewScorecardRatings(ctx, INTERVIEW.id, ratings)).resolves.toEqual(PREVIEW);
      expect(s.decisions.latestAssessment).toHaveBeenCalledWith(ctx, DANIEL, JOB.jobId);
      expect(s.decisions.previewScoreChange).toHaveBeenCalledWith(ctx, {
        assessmentId: id(90),
        interviewId: INTERVIEW.id,
        changes: ratings,
      });
      expect(s.decisions.applyScoreChange).not.toHaveBeenCalled();
      expect(s.decisions.recordSummaryEvidence).not.toHaveBeenCalled();
      expect(s.publishSubmitted).not.toHaveBeenCalled();
      expect(s.calls).toEqual([]);
      expect(s.summaries).toEqual([]);
    }
  });

  // SAFETY: mutation check: removed the holdsScorecard check from scorecardHolder -> this test failed (resolved, assessment read)
  it("a recruiter, the job's hiring owner and another interviewer are refused, and read no assessment", async () => {
    for (const ctx of [ctxAs('recruiter'), ctxAs('hiring_owner', HASSAN), ctxAs('interviewer', NOOR)]) {
      const s = setup();
      await expect(s.useCases.previewScorecardRatings(ctx, INTERVIEW.id, ratings)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(s.decisions.latestAssessment).not.toHaveBeenCalled();
    }
  });

  it('the interviewer is refused on a job they cannot reach', async () => {
    const s = setup({ ...INTERVIEW, jobId: id(11) });
    await expect(
      s.useCases.previewScorecardRatings(ctxAs('interviewer', LINA), INTERVIEW.id, ratings),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(s.decisions.previewScoreChange).not.toHaveBeenCalled();
  });

  it('no assessment, a refusal by the assessment, another interview and malformed ratings are refused', async () => {
    const s = setup();
    const lina = ctxAs('interviewer', LINA);
    await expect(s.useCases.previewScorecardRatings(lina, id(61), ratings)).rejects.toMatchObject({
      code: 'interview_not_found',
    });
    s.decisions.latestAssessment.mockResolvedValueOnce(null);
    await expect(s.useCases.previewScorecardRatings(lina, INTERVIEW.id, ratings)).rejects.toMatchObject({
      code: 'not_assessed',
    });
    s.decisions.previewScoreChange.mockRejectedValueOnce(
      Object.assign(new Error('not yet scored'), { name: 'ScoreChangeError' }),
    );
    await expect(s.useCases.previewScorecardRatings(lina, INTERVIEW.id, ratings)).rejects.toMatchObject({
      code: 'preview_changed',
    });
    const twice = [...ratings, { competencyId: RETRIEVAL, rating: 'not_shown' as const }];
    await expect(s.useCases.previewScorecardRatings(lina, INTERVIEW.id, twice)).rejects.toThrow(
      'One rating per competency',
    );
    await expect(s.useCases.previewScorecardRatings(lina, INTERVIEW.id, [])).rejects.toThrow();
  });
});

// AIV-P2-101 part B: a transcript stored by speaker, analysed by line. Rami Panel interviews Daniel Novak.
describe('analysing a stored transcript', () => {
  const LINES: TranscriptLine[] = [
    { role: 'interviewer', startMs: 853_000, endMs: 856_000, text: 'Did you build the 200-question evaluation set?' },
    {
      role: 'candidate',
      startMs: 857_000,
      endMs: 862_000,
      text: 'I built a 200-question set and graded it with two reviewers',
    },
    {
      role: 'interviewer',
      startMs: 1_500_000,
      endMs: 1_503_000,
      text: 'So you also owned the cost dashboards, right?',
    },
    { role: 'candidate', startMs: 1_504_000, endMs: 1_505_000, text: 'Right.' },
  ];
  const { text } = renderTranscript(LINES);
  const cite = (quote: string, at = text.indexOf(quote)) => ({ quote, start: at, end: at + quote.length });
  const ANSWER = 'I built a 200-question set and graded it with two reviewers';

  async function analysed(findings: { competencyId: string; quote: string; at?: number }[]) {
    const s = setup();
    s.transcript.stored = {
      id: id(80),
      workspaceId: 'w1',
      interviewId: INTERVIEW.id,
      source: 'upload',
      createdBy: LINA,
      createdAt: NOW,
      purgeAfter: NOW,
      purgedAt: null,
      lines: LINES,
    };
    s.analysis.mapSummary.mockResolvedValueOnce({
      promptVersion: 'interviews.mapSummary@7',
      answer: {
        findings: findings.map(({ competencyId, quote, at }) => ({
          competencyId,
          finding: 'clearly_shown' as const,
          reason: 'What the line says.',
          citations: [cite(quote, at)],
        })),
      },
    });
    const { summaryId } = await s.useCases.submitTranscriptSummary(ctxAs('interviewer', LINA), INTERVIEW.id);
    expect(s.summaries.at(-1)).toMatchObject({ text: null, transcriptId: id(80) });
    await s.analyse(summaryId);
    return { s, summaryId, sent: s.analysis.mapSummary.mock.calls[0]?.[0] };
  }

  it('sends numbered lines with times and roles, never a speaker name, as a transcript', async () => {
    const { sent } = await analysed([]);
    expect(sent?.transcript).toBe(true);
    expect(sent?.text.split('\n')[1]).toBe(`L2 [14:17] [CANDIDATE]: ${ANSWER}`);
  });

  it("a candidate's answer fills with its time: 14:17 · “…”, and only filling writes the draft", async () => {
    const { s, summaryId } = await analysed([{ competencyId: 'C1', quote: ANSWER }]);
    const [retrieval] = await s.store.proposals('w1', summaryId);
    expect(retrieval).toMatchObject({ finding: 'clearly_shown', excerpt: ANSWER, excerptAtMs: 857_000, note: null });
    await s.useCases.fillScorecardFromSummary(ctxAs('interviewer', LINA), summaryId, [RETRIEVAL]);
    expect(s.calls).toContain('draft');
  });

  // SAFETY: mutation check: `isQuestion` always false in transcriptVerdict -> both rows failed (clearly_shown, no note)
  it.each([
    ["the interviewer's question", 'Did you build the 200-question evaluation set?'],
    ['"Right." to a leading question', 'Right.'],
  ])('%s earns nothing: "Answer led by the interviewer · not counted"', async (_case, quote) => {
    const { s, summaryId } = await analysed([{ competencyId: 'C2', quote }]);
    const cost = (await s.store.proposals('w1', summaryId)).find((p) => p.competencyId === COST);
    expect(cost).toMatchObject({ finding: 'not_mentioned', excerpt: null, note: 'led_by_interviewer' });
    expect(cost?.proposedStrength).toBeNull();
  });

  it('a quote across two lines, or holding a label, fills nothing', async () => {
    const label = `[14:17] [CANDIDATE]: ${ANSWER.slice(0, 10)}`;
    const { s, summaryId } = await analysed([{ competencyId: 'C1', quote: label }]);
    expect((await s.store.proposals('w1', summaryId))[0]).toMatchObject({ finding: 'not_mentioned', note: null });
  });

  it('a purged transcript cannot be analysed: "Transcript deleted after 30 days"', async () => {
    const s = setup();
    s.transcript.stored = {
      id: id(80),
      workspaceId: 'w1',
      interviewId: INTERVIEW.id,
      source: 'upload',
      createdBy: LINA,
      createdAt: NOW,
      purgeAfter: NOW,
      purgedAt: NOW,
      lines: [],
    };
    await expect(s.useCases.submitTranscriptSummary(ctxAs('interviewer', LINA), INTERVIEW.id)).rejects.toMatchObject({
      code: 'transcript_purged',
      message: 'Transcript deleted after 30 days',
    });
  });

  it('a recruiter, who reads no transcript, cannot have it analysed', async () => {
    const s = setup();
    await expect(s.useCases.submitTranscriptSummary(ctxAs('recruiter'), INTERVIEW.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});
