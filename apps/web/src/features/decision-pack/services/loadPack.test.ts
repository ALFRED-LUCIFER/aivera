import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadJobPacks, loadPack, loadPackPreview } from './loadPack.ts';

// AIV-P2-010, AIV-P2-011: the pack page's reads, with the workspace context, decisions, jobs and intake faked. Their own checks are
// proven against PostgreSQL in tests/integration/src/decisions.test.ts. Synthetic cast and ids only.
const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const [JOB, OTHER_JOB, PACK, V2] = [id(1), id(2), id(3), id(4)];
const at = new Date('2026-11-17T08:00:00.000Z');
const AYESHA = id(6);
const fake = vi.hoisted(() => ({
  workspace: true,
  ctx: {} as object,
  getPack: vi.fn(),
  listPacks: vi.fn(),
  header: vi.fn(),
  applicants: vi.fn(),
  getUser: vi.fn(),
  getWorkspace: vi.fn(),
  clientName: vi.fn(),
  approvedRubric: vi.fn(),
  snapshot: vi.fn(),
  latest: vi.fn(),
  countAssessed: vi.fn(),
  cvStatuses: vi.fn(),
  questions: vi.fn(),
  evidence: vi.fn(),
}));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: object) => Promise<unknown>) =>
    fake.workspace ? { value: await fn(fake.ctx) } : null,
  getWorkspaces: () => ({ getWorkspace: fake.getWorkspace }),
  clientName: fake.clientName,
}));
vi.mock('@/server/decisions', () => ({ getDecisions: () => ({ getPack: fake.getPack, listPacks: fake.listPacks }) }));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({ getJobHeader: fake.header }),
  getApprovedRubricReads: () => ({ approvedRubric: fake.approvedRubric }),
}));
vi.mock('@/server/assessment', () => ({
  readSnapshotAsSystem: fake.snapshot,
  getAssessment: () => ({
    getLatestAssessment: fake.latest,
    countAssessed: fake.countAssessed,
    getSuggestedQuestions: fake.questions,
  }),
}));
vi.mock('@/server/evidence', () => ({
  getEvidence: () => ({ listCvStatuses: fake.cvStatuses, listEvidenceForCandidate: fake.evidence }),
}));
vi.mock('@/server/auth', () => ({ getIdentity: () => ({ getUser: fake.getUser }) }));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listApplicationsForJob: fake.applicants }) }));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
}));

const SARA_FACTS = {
  notice: 30,
  salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'AED' as const },
  location: 'Dubai',
  languages: ['English', 'Arabic'],
  availability: 'Weekdays after 4 pm',
};
const stored = (jobId = JOB) => ({
  id: PACK,
  jobId,
  name: 'Round 2 shortlist',
  rubricVersionId: V2,
  preparedAt: at,
  members: [{ candidateId: 'p1', backedScore: 68, upperBound: 84, addedBy: AYESHA, addedAt: at }],
  summaries: [],
  decisions: [] as { candidateId: string; decision: string; decidedBy: string; decidedAt: Date }[],
  hires: [] as { candidateId: string; recordedBy: string; recordedAt: Date }[],
  mayDecide: false,
  // AIV-P1-174: what the recruiter knows, by member.
  note: 'Huda needs a Sunday slot.',
  facts: [{ candidateId: 'p1', ...SARA_FACTS }],
  mayPrepare: true,
});
const [LLM, COST] = [id(10), id(11)];
const RUBRIC = {
  id: V2,
  competencies: [
    { id: LLM, name: 'LLM systems in production', weightPercent: 60, levelNeeded: 3 },
    { id: COST, name: 'Cost and reliability', weightPercent: 40, levelNeeded: 2 },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  fake.workspace = true;
  fake.getPack.mockResolvedValue(stored());
  fake.getUser.mockResolvedValue({ id: AYESHA, email: 'ap@example.com', displayName: 'Ayesha Perera' });
  fake.header.mockResolvedValue({
    job: { title: 'Senior AI Engineer' },
    approved: { id: V2, version: 2, successStatement: 'Ships reliable AI features.' },
  });
  fake.applicants.mockResolvedValue([
    { personId: 'p1', displayName: 'Sara Al Qahtani' },
    { personId: 'p2', displayName: 'Arjun Menon' },
  ]);
  fake.approvedRubric.mockResolvedValue(RUBRIC);
  fake.clientName.mockResolvedValue(null);
  fake.latest.mockResolvedValue(null);
  fake.countAssessed.mockResolvedValue({ [JOB]: 2 });
  fake.cvStatuses.mockResolvedValue([]);
  fake.questions.mockResolvedValue(null);
  fake.evidence.mockResolvedValue([]);
});

const joined = (candidateId: string, backedScore: number, upperBound: number) => ({
  candidateId,
  backedScore,
  upperBound,
  addedBy: AYESHA,
  addedAt: at,
});

describe('loadPack', () => {
  it('the pack with the job, its scoring guide version, each member by name, and how many others stay in the ranking', async () => {
    expect(await loadPack(JOB, PACK)).toEqual({
      jobId: JOB,
      packId: PACK,
      name: 'Round 2 shortlist',
      job: 'Senior AI Engineer',
      client: null,
      preparedAt: at,
      rubricVersion: 2,
      role: {
        successStatement: 'Ships reliable AI features.',
        competencies: [
          { name: 'LLM systems in production', weightPercent: 60 },
          { name: 'Cost and reliability', weightPercent: 40 },
        ],
      },
      members: [
        {
          candidateId: 'p1',
          name: 'Sara Al Qahtani',
          backedScore: 68,
          upperBound: 84,
          added: { by: 'Ayesha Perera', at },
          summary: { status: 'preparing' },
          decision: null,
          facts: SARA_FACTS,
        },
      ],
      note: 'Huda needs a Sunday slot.',
      mayPrepare: true,
      others: 1,
      mayDecide: false,
      decided: null,
      hires: [],
    });
    expect(fake.getUser).toHaveBeenCalledWith(AYESHA);
  });

  // AIV-P1-165 section 13: the cards read in order of evidence score, and an agency's pack names the job's client.
  it('orders the members by evidence score, highest first, and names the client of an agency job', async () => {
    const CLIENT = id(9);
    fake.getPack.mockResolvedValue({
      ...stored(),
      members: [joined('maria', 31, 69), joined('priya', 49, 77), joined('daniel', 55, 78)],
    });
    fake.header.mockResolvedValue({
      job: { title: 'Senior Product Manager, Payments', clientId: CLIENT },
      approved: null,
    });
    fake.clientName.mockResolvedValue('Falcon Pay');
    const page = await loadPack(JOB, PACK);
    if (!page || page === 'notFound') throw new Error('The pack did not load.');
    expect(page.members.map((m) => m.candidateId)).toEqual(['daniel', 'priya', 'maria']);
    expect(page.client).toBe('Falcon Pay');
    expect(fake.clientName).toHaveBeenCalledWith(fake.ctx, CLIENT);
    expect((await loadPackPreview(JOB, PACK)) as object).toMatchObject({ preparedFor: 'Falcon Pay' });
  });

  // AIV-P2-012: "Already decided": the decisions are shown read-only with who recorded them and when.
  it('a decided pack: each member with their decision, and who recorded the decisions and when', async () => {
    const HASSAN = id(8);
    const decidedAt = new Date('2026-11-18T09:30:00.000Z');
    fake.getPack.mockResolvedValue({
      ...stored(),
      mayDecide: true,
      decisions: [{ candidateId: 'p1', decision: 'advance', decidedBy: HASSAN, decidedAt }],
    });
    fake.getUser.mockImplementation(async (userId: string) =>
      userId === HASSAN ? { id: HASSAN, email: 'hassan@example.com', displayName: 'Hassan Haddad' } : null,
    );
    const page = await loadPack(JOB, PACK);
    expect(page !== 'notFound' && page && [page.mayDecide, page.decided, page.members[0]?.decision]).toEqual([
      true,
      { by: 'Hassan Haddad', at: decidedAt },
      'advance',
    ]);
  });

  // SAFETY: mutation check: used the page's `decided` (email fallback) in the preview -> this test failed (an address in the view)
  it('AIV-P1-218: the shared view carries each decision and the recorder by display name, never an address', async () => {
    const ZAID = id(8);
    const decidedAt = new Date('2026-12-04T09:30:00.000Z');
    fake.getPack.mockResolvedValue({
      ...stored(),
      decisions: [{ candidateId: 'p1', decision: 'hold', decidedBy: ZAID, decidedAt }],
    });
    fake.getUser.mockImplementation(async (userId: string) =>
      userId === ZAID ? { id: ZAID, email: 'zaid@example.com', displayName: null } : null,
    );
    const preview = await loadPackPreview(JOB, PACK);
    expect(preview !== 'notFound' && preview && [preview.decided, preview.members[0]?.decision]).toEqual([
      { by: null, at: decidedAt },
      'hold',
    ]);
    expect(JSON.stringify(preview)).not.toContain('@example.com');
  });

  it('who added a member: their email with no display name; no line once the account is gone, nor on older members', async () => {
    fake.getPack.mockResolvedValue({
      ...stored(),
      members: [
        { candidateId: 'p1', backedScore: 68, upperBound: 84, addedBy: AYESHA, addedAt: at },
        { candidateId: 'p2', backedScore: 64, upperBound: 76, addedBy: id(7), addedAt: at },
        { candidateId: 'p3', backedScore: 60, upperBound: 76, addedBy: null, addedAt: null },
      ],
    });
    fake.getUser.mockImplementation(async (userId: string) =>
      userId === AYESHA ? { id: AYESHA, email: 'ap@example.com', displayName: null } : null,
    );
    const page = await loadPack(JOB, PACK);
    expect(page !== 'notFound' && page?.members.map((m) => m.added)).toEqual([
      { by: 'ap@example.com', at },
      null,
      null,
    ]);
  });

  it('no scoring guide version, role or weights once the job has approved another', async () => {
    fake.header.mockResolvedValue({ job: { title: 'Senior AI Engineer' }, approved: { id: id(9), version: 3 } });
    fake.approvedRubric.mockResolvedValue({ ...RUBRIC, id: id(9) });
    expect(await loadPack(JOB, PACK)).toMatchObject({ rubricVersion: null, role: null });
  });

  // SAFETY: mutation check: removed the `pack?.jobId !== jobId` check from loadPack -> this test failed (the pack was returned)
  it("a pack of another job under this job's address is not found, and nothing else is read", async () => {
    fake.getPack.mockResolvedValue(stored(OTHER_JOB));
    expect(await loadPack(JOB, PACK)).toBe('notFound');
    expect(fake.applicants).not.toHaveBeenCalled();
  });

  it('a missing pack, or a malformed id, is not found', async () => {
    fake.getPack.mockResolvedValue(null);
    expect(await loadPack(JOB, PACK)).toBe('notFound');
    fake.getPack.mockClear();
    expect(await loadPack('not-a-uuid', PACK)).toBe('notFound');
    expect(await loadPack(JOB, 'not-a-uuid')).toBe('notFound');
    expect(fake.getPack).not.toHaveBeenCalled();
  });

  it('an interviewer gets the 403 page; no workspace is null', async () => {
    fake.getPack.mockRejectedValue(new ForbiddenError());
    await expect(loadPack(JOB, PACK)).rejects.toThrow('403');
    fake.workspace = false;
    expect(await loadPack(JOB, PACK)).toBeNull();
  });
});

/** A stored suggested question citing `itemId` (null: the job's scoring guide). */
const question = (text: string, itemId: string | null) => ({
  text,
  strongAnswer: 'Names the eval set.',
  weakAnswer: 'Stays general.',
  citations: [{ itemId, quote: 'raised answer accuracy' }],
});

describe('card text (AIV-P2-011) and loadPackPreview (AIV-P1-116)', () => {
  const [SNAP_SARA, SNAP_ARJUN] = [id(12), id(13)];
  const result = (proven: number, claimed: number, needed: number, competencyId: string, weightPercent: number) => ({
    competencyId,
    weightPercent,
    levelNeeded: needed,
    mandatory: true,
    proven: proven === 0 ? { level: 0, itemIds: [] } : { level: proven, itemIds: [id(20)] },
    claimedLevel: claimed,
    claimItemIds: [],
  });
  const summary = {
    strengths: [
      {
        text: 'The candidate authored 412 of 460 commits.',
        citations: [{ itemId: id(20), label: 'llm-eval-harness', quote: 'authored 412 of 460 commits', claim: false }],
      },
    ],
    risks: [],
    round1: null,
    recommendation: {
      action: 'advance',
      focus: null,
      citations: [{ itemId: null, label: 'Assessment', quote: 'Work meets', claim: false }],
    },
  };
  const summaryRow = (candidateId: string, ready: boolean) => ({
    candidateId,
    status: ready ? 'ready' : 'unavailable',
    promptVersion: ready ? 'decisions.summariseMember@1' : null,
    summary: ready ? summary : null,
  });

  beforeEach(() => {
    fake.getPack.mockResolvedValue({
      ...stored(),
      members: [
        { candidateId: 'p1', assessmentId: SNAP_SARA, backedScore: 68, upperBound: 84, addedBy: null, addedAt: null },
        { candidateId: 'p2', assessmentId: SNAP_ARJUN, backedScore: 64, upperBound: 76, addedBy: null, addedAt: null },
      ],
      summaries: [summaryRow('p1', true), summaryRow('p2', false)],
    });
    fake.getWorkspace.mockResolvedValue({ name: 'Gulf Talent Partners' });
    fake.snapshot.mockImplementation(async (_ctx: object, assessmentId: string) => ({
      id: assessmentId,
      competencies: [result(4, 4, 3, LLM, 60), result(1, 4, 2, COST, 40)],
    }));
    // Sara's latest result is the one she joined with; Arjun has been assessed again since.
    fake.latest.mockImplementation(async (_ctx: object, candidateId: string) => ({
      id: candidateId === 'p1' ? SNAP_SARA : id(14),
      competencies: [result(4, 4, 3, LLM, 60), result(1, 4, 2, COST, 40)],
    }));
    fake.cvStatuses.mockResolvedValue([
      { candidateId: 'p1', cv: { sourceId: id(16), fileId: null, status: 'parsed' }, mappingFailed: null },
      { candidateId: 'p2', cv: { sourceId: id(17), fileId: null, status: 'parsed' }, mappingFailed: 'failed' },
      { candidateId: 'p3', cv: { sourceId: id(18), fileId: null, status: 'pending' }, mappingFailed: null },
      { candidateId: 'p4', cv: null, mappingFailed: null },
    ]);
  });

  // SAFETY: mutation check: kept the latest result's levels without comparing its id to the member's -> this test failed
  it("the workspace's name, the pack, and per member the stored cited summary, or the assessment's own levels when it is unavailable; no model is called", async () => {
    const preview = await loadPackPreview(JOB, PACK);
    expect(preview).toEqual({
      workspace: 'Gulf Talent Partners',
      name: 'Round 2 shortlist',
      job: 'Senior AI Engineer',
      preparedFor: null,
      preparedAt: at,
      note: 'Huda needs a Sunday slot.',
      decided: null,
      competencies: [
        { competencyId: LLM, name: 'LLM systems in production', weightPercent: 60, needed: 3 },
        { competencyId: COST, name: 'Cost and reliability', weightPercent: 40, needed: 2 },
      ],
      counts: { cvsRead: 2, assessed: 2, asOf: expect.any(Date) },
      members: [
        {
          candidateId: 'p1',
          name: 'Sara Al Qahtani',
          backedScore: 68,
          upperBound: 84,
          summary: { status: 'ready', summary },
          facts: SARA_FACTS,
          levels: [
            { competencyId: LLM, name: 'LLM systems in production', proven: 4, claimed: 4, needed: 3 },
            { competencyId: COST, name: 'Cost and reliability', proven: 1, claimed: 4, needed: 2 },
          ],
          questions: { status: 'not_suggested' },
          decision: null,
        },
        {
          candidateId: 'p2',
          name: 'Arjun Menon',
          backedScore: 64,
          upperBound: 76,
          facts: null,
          summary: {
            status: 'unavailable',
            strengths: [{ competencyId: LLM, name: 'LLM systems in production', proven: 4, claimed: 4, needed: 3 }],
            risks: [{ competencyId: COST, name: 'Cost and reliability', proven: 1, claimed: 4, needed: 2 }],
          },
          // Assessed again since he joined: "Not yet available" in his column.
          levels: null,
          questions: { status: 'not_suggested' },
          decision: null,
        },
      ],
    });
    // The counts and levels are this job's, for the pack's members only.
    expect(fake.countAssessed).toHaveBeenCalledWith(fake.ctx, [JOB]);
    expect(fake.cvStatuses).toHaveBeenCalledWith(fake.ctx, JOB, ['p1', 'p2']);
    expect(fake.latest.mock.calls.map(([, c, j]) => [c, j])).toEqual([
      ['p1', JOB],
      ['p2', JOB],
    ]);
    // Only the unavailable member's snapshot is read, by the id it joined with, for its levels.
    expect(fake.snapshot.mock.calls.map(([, assessmentId]) => assessmentId)).toEqual([SNAP_ARJUN]);
  });

  it("a replaced member's levels are not shown, nor a member the reader may no longer see, nor any once the rubric moved on", async () => {
    fake.latest.mockImplementation(async (_ctx: object, candidateId: string) => {
      if (candidateId === 'p2') throw new ForbiddenError();
      return { id: SNAP_SARA, competencies: [result(4, 4, 3, LLM, 60)] };
    });
    const preview = await loadPackPreview(JOB, PACK);
    expect(preview !== 'notFound' && preview?.members.map((m) => m.levels?.length ?? null)).toEqual([1, null]);
    fake.approvedRubric.mockResolvedValue({ ...RUBRIC, id: id(15) });
    fake.latest.mockClear();
    const moved = await loadPackPreview(JOB, PACK);
    expect(moved !== 'notFound' && [moved?.competencies, moved?.members.map((m) => m.levels)]).toEqual([
      null,
      [null, null],
    ]);
    expect(fake.latest).not.toHaveBeenCalled();
  });

  it("AIV-P1-176: each member's stored questions, read only, up to 3 with their sources' names; stale ones not shown", async () => {
    fake.questions.mockImplementation(async (_ctx: object, candidateId: string) =>
      candidateId === 'p1'
        ? {
            status: 'suggested',
            resultId: SNAP_SARA,
            stale: false,
            suggestedAt: at,
            gaps: [
              { competencyId: COST, questions: [question('How did you cut cost?', id(21)), question('And?', null)] },
              { competencyId: LLM, questions: [question('Which model?', id(21)), question('Fourth?', id(21))] },
            ],
          }
        : { status: 'suggested', resultId: id(14), stale: true, suggestedAt: at, gaps: [] },
    );
    fake.evidence.mockResolvedValue([
      { id: id(21), source: { kind: 'cv', label: 'CV', url: null }, excerptSpan: 'page 1', strength: 'claim' },
    ]);
    const preview = await loadPackPreview(JOB, PACK);
    expect(preview !== 'notFound' && preview?.members.map((m) => m.questions)).toEqual([
      {
        status: 'suggested',
        questions: [
          { text: 'How did you cut cost?', sources: ['CV, page 1'] },
          { text: 'And?', sources: [null] },
          { text: 'Which model?', sources: ['CV, page 1'] },
        ],
      },
      { status: 'stale' },
    ]);
    // For this job, for the pack's members only; the evidence only for the current set, never a model call.
    expect(fake.questions.mock.calls.map(([, c, j]) => [c, j])).toEqual([
      ['p1', JOB],
      ['p2', JOB],
    ]);
    expect(fake.evidence.mock.calls.map(([, c, j]) => [c, j])).toEqual([['p1', JOB]]);
    // A member the reader may no longer see: none asked for yet, as with no snapshot.
    fake.questions.mockRejectedValue(new ForbiddenError());
    const hidden = await loadPackPreview(JOB, PACK);
    expect(hidden !== 'notFound' && hidden?.members.map((m) => m.questions.status)).toEqual([
      'not_suggested',
      'not_suggested',
    ]);
  });

  it('"Prepared for": an in-house job names its hiring owner; an agency job its client, never its owner', async () => {
    const HASSAN = id(8);
    fake.header.mockResolvedValue({ job: { title: 'Senior AI Engineer', hiringOwnerUserId: HASSAN }, approved: null });
    fake.getUser.mockResolvedValue({ id: HASSAN, email: 'hassan@example.com', displayName: 'Hassan Barakat' });
    expect(await loadPackPreview(JOB, PACK)).toMatchObject({ preparedFor: 'Hassan Barakat' });
    fake.header.mockResolvedValue({
      job: { title: 'Senior AI Engineer', hiringOwnerUserId: HASSAN, clientId: id(9) },
      approved: null,
    });
    expect(await loadPackPreview(JOB, PACK)).toMatchObject({ preparedFor: null });
  });

  it('a member with no summary stored yet is "preparing", and nothing is read for it', async () => {
    fake.getPack.mockResolvedValue({ ...(await fake.getPack()), summaries: [] });
    fake.getPack.mockClear();
    const page = await loadPack(JOB, PACK);
    expect(page !== 'notFound' && page?.members.map((m) => m.summary)).toEqual([
      { status: 'preparing' },
      { status: 'preparing' },
    ]);
    expect(fake.snapshot).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: cardOf read another assessment id than the member's -> this test failed
  it("an unavailable member's levels are those of the snapshot they joined with, read by its id, never a newer result", async () => {
    await loadPack(JOB, PACK);
    expect(fake.snapshot).toHaveBeenCalledWith(expect.anything(), SNAP_ARJUN);
  });

  it('once another rubric version is approved, an unavailable member reads no assessment (its competencies would have no names)', async () => {
    fake.approvedRubric.mockResolvedValue({ ...RUBRIC, id: id(15) });
    const page = await loadPack(JOB, PACK);
    expect(page !== 'notFound' && page?.members[1]?.summary).toEqual({
      status: 'unavailable',
      strengths: [],
      risks: [],
    });
    expect(fake.snapshot).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: removed the `pack?.jobId !== jobId` check from withPack -> this test failed (another job's pack was previewed)
  it("another job's pack, or none for a hiring owner not granted the job (getPack hides it): not found, no assessment read", async () => {
    fake.getPack.mockResolvedValue({ ...stored(OTHER_JOB), summaries: [] });
    expect(await loadPackPreview(JOB, PACK)).toBe('notFound');
    fake.getPack.mockResolvedValue(null);
    expect(await loadPackPreview(JOB, PACK)).toBe('notFound');
    expect(fake.snapshot).not.toHaveBeenCalled();
  });

  it('an interviewer gets the 403 page; a malformed id is not found', async () => {
    fake.getPack.mockRejectedValue(new ForbiddenError());
    await expect(loadPackPreview(JOB, PACK)).rejects.toThrow('403');
    expect(await loadPackPreview(JOB, 'not-a-uuid')).toBe('notFound');
  });
});

describe('loadJobPacks', () => {
  it("the job's undecided packs, each with its member count", async () => {
    fake.listPacks.mockResolvedValue([
      { id: PACK, name: 'Round 2 shortlist', status: 'ready', candidateIds: ['p1', 'p2'] },
      { id: id(5), name: 'Round 1 shortlist', status: 'decided', candidateIds: ['p3'] },
    ]);
    expect(await loadJobPacks(JOB)).toEqual([{ id: PACK, name: 'Round 2 shortlist', members: 2 }]);
  });

  it('an interviewer gets the 403 page; a malformed id is not found', async () => {
    fake.listPacks.mockRejectedValue(new ForbiddenError());
    await expect(loadJobPacks(JOB)).rejects.toThrow('403');
    expect(await loadJobPacks('not-a-uuid')).toBe('notFound');
  });
});
