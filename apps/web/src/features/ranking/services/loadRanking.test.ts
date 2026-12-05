import { IntakeError } from '@credalent/intake';
import { ForbiddenError } from '@credalent/workspaces';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRanking } from './loadRanking.ts';

// AIV-P1-034: the ranked table's read, with the workspace context, intake, assessment and the scoring guide read faked.
// Synthetic cast and ids only.
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const applications = (...jobIds: string[]) => jobIds.map((jobId) => ({ jobId, stage: 'new', sources: ['email'] }));
const VERSION = '0190d4a2-0000-7000-9000-000000000002';
const ctx = { userId: 'u1', workspaceId: '0190d4a2-0000-7000-8000-000000000001', role: 'recruiter', tx: {} };
const fake = vi.hoisted(() => ({
  interviews: vi.fn(async (_ctx: unknown, _filter: string): Promise<unknown[]> => []),
  list: vi.fn(),
  ranking: vi.fn(),
  rubric: vi.fn(),
  detect: vi.fn(async (): Promise<unknown[]> => []),
  preview: vi.fn(),
  jobs: vi.fn(),
  packs: vi.fn(async (): Promise<unknown[]> => []),
  statuses: vi.fn(async (_ctx: unknown, _jobId: string, _ids: string[]): Promise<unknown[]> => []),
  fileNames: vi.fn(async (_ctx: unknown, _ids: string[]) => new Map<string, string>()),
}));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
}));
// AIV-P1-036: the `compare` flag is on here, so the role alone decides the bulk actions.
vi.mock('@/server/flags', () => ({ enabledFlags: () => new Set(['compare']) }));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listApplicationsForJob: fake.list }) }));
vi.mock('@/server/assessment', () => ({ getAssessment: () => ({ listRanking: fake.ranking }) }));
vi.mock('@/server/decisions', () => ({ getDecisions: () => ({ listPacks: fake.packs }) }));
// AIV-P1-165: each applicant's CV state and file name; none unless a test sets them.
vi.mock('@/server/evidence', () => ({ getEvidence: () => ({ listCvStatuses: fake.statuses }) }));
vi.mock('@/server/files', () => ({ getFiles: () => ({ files: { fileNames: fake.fileNames } }) }));
// AIV-P2-007: each application's current round; none unless a test sets them.
vi.mock('@/server/interviews', () => ({ getInterviews: () => ({ listInterviews: fake.interviews }) }));
vi.mock('@/server/jobs', () => ({
  getApprovedRubricReads: () => ({ approvedRubric: fake.rubric }),
  getJobs: () => ({ listJobs: fake.jobs, getJob: async () => ({ title: 'Senior AI Engineer' }) }),
}));
vi.mock('@/server/people', () => ({
  getCandidates: () => ({ detectDuplicates: fake.detect, previewMerge: fake.preview }),
}));

const at = new Date('2026-11-14T08:00:00.000Z');
const sara = { applicationId: 'a1', personId: 'p1', displayName: 'Sara Al Qahtani', stage: 'new', receivedAt: at };
const ranked = {
  candidateId: 'p1',
  rank: 1,
  backedScore: 68,
  upperBound: 84,
  verifiedScore: null,
  skills: [],
  meetsNeed: 4,
  competencyCount: 6,
  confidence: 'High',
  missingCritical: ['c5'],
  gaps: ['c5'],
  assessedAt: at,
};
const rubric = (id: string) => ({ id, competencies: [{ id: 'c5', name: 'Product judgement' }] });

afterEach(() => vi.restoreAllMocks());

const unnamed = (n: number) => ({
  ...sara,
  applicationId: `a${n}`,
  personId: `p${n}`,
  displayName: 'Unnamed applicant',
});
const cv = (status: string, fileId: string | null = null) => ({ sourceId: `s-${status}`, fileId, status });

describe('loadRanking: each row says its own status while CVs are read (AIV-P1-165 §7)', () => {
  const FILE = '0190d4a2-0000-7000-8000-0000000000f1';
  // A file name can name the candidate: this one does, so a leak would show.
  const FILE_NAME = 'Maria-Santos-CV.pdf';
  const setUp = () => {
    fake.list.mockResolvedValue([sara, unnamed(2), unnamed(3), unnamed(4), unnamed(5), unnamed(6), unnamed(7)]);
    fake.ranking.mockResolvedValue({ status: 'ranked', rubricVersionId: VERSION, rows: [ranked] });
    fake.rubric.mockResolvedValue(rubric(VERSION));
    fake.statuses.mockResolvedValue([
      { candidateId: 'p1', cv: cv('parsed'), mappingFailed: null },
      { candidateId: 'p2', cv: cv('pending', FILE), mappingFailed: null },
      { candidateId: 'p3', cv: cv('unreadable'), mappingFailed: null },
      { candidateId: 'p4', cv: cv('failed'), mappingFailed: null },
      { candidateId: 'p5', cv: cv('waiting'), mappingFailed: null },
      { candidateId: 'p6', cv: cv('parsed'), mappingFailed: 'failed' },
      { candidateId: 'p7', cv: null, mappingFailed: null },
    ]);
    fake.fileNames.mockResolvedValue(new Map([[FILE, FILE_NAME]]));
  };
  afterEach(() => {
    ctx.role = 'recruiter';
    fake.statuses.mockResolvedValue([]);
    fake.fileNames.mockResolvedValue(new Map());
  });

  it('reading, unreadable, failed, waiting, could not assess and no CV; "Try again" only where it can help', async () => {
    setUp();
    const data = await loadRanking(JOB);
    if (!data || data === 'notFound') throw new Error('no ranking');
    const byId = new Map(data.rows.map((row) => [row.personId, row]));
    // Scored: the score speaks, no CV state.
    expect(byId.get('p1')?.cv).toBeUndefined();
    expect(byId.get('p2')).toMatchObject({ cv: { state: 'reading', retry: null }, fileName: FILE_NAME });
    expect(byId.get('p3')?.cv).toEqual({ state: 'unreadable', retry: null });
    expect(byId.get('p4')?.cv).toEqual({ state: 'failed', retry: { kind: 'cv', sourceId: 's-failed' } });
    expect(byId.get('p5')?.cv).toEqual({ state: 'waiting', retry: null });
    expect(byId.get('p6')?.cv).toEqual({
      state: 'couldNotAssess',
      retry: { kind: 'mapping', candidateId: 'p6', jobId: JOB },
    });
    expect(byId.get('p7')?.cv).toEqual({ state: 'noCv', retry: null });
    expect(fake.statuses).toHaveBeenCalledWith(ctx, JOB, ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
    // Only the unnamed applicant's CV file is named.
    expect(fake.fileNames).toHaveBeenCalledWith(ctx, [FILE]);
  });

  // SAFETY: mutation check: logged the rows' file names under the allowlisted `credalent.intake.applications` key ->
  // this test failed (the line contained "Maria-Santos-CV")
  it('the file name reaches the page only: never the log line, nor any link the row builds', async () => {
    setUp();
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const data = await loadRanking(JOB);
    expect(data !== 'notFound' && data?.rows.find((r) => r.personId === 'p2')?.fileName).toBe(FILE_NAME);
    const logged = write.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(logged).toContain('ranking listed');
    expect(logged).not.toMatch(/Maria|Santos|\.pdf/);
  });

  // SAFETY: mutation check: set `mayReassess` to true for every role -> this test failed (a hiring owner got "Re-assess")
  it.each(['hiring_owner', 'interviewer'])(
    'a %s sees each status, with no "Try again", no "Re-assess" and no file name',
    async (role) => {
      setUp();
      ctx.role = role;
      const data = await loadRanking(JOB);
      if (!data || data === 'notFound') throw new Error('no ranking');
      expect(data.rows.every((row) => !row.cv?.retry && !row.reassess && !row.fileName)).toBe(true);
      expect(data.rows.find((r) => r.personId === 'p4')?.cv?.state).toBe('failed');
      expect(fake.fileNames).not.toHaveBeenCalled();
    },
  );

  it('a recruiter gets "Re-assess" on the scored row only, for that candidate and job (AIV-P1-201)', async () => {
    setUp();
    const data = await loadRanking(JOB);
    if (!data || data === 'notFound') throw new Error('no ranking');
    expect(data.rows.filter((row) => row.reassess).map((row) => row.reassess)).toEqual([
      { kind: 'reassess', candidateId: 'p1', jobId: JOB },
    ]);
  });

  it('before the scoring guide is approved a read CV waits for approval, and nothing is "assessing"', async () => {
    setUp();
    fake.ranking.mockResolvedValue({ status: 'awaiting_rubric' });
    const data = await loadRanking(JOB);
    expect(data !== 'notFound' && data?.rows.find((r) => r.personId === 'p1')?.cv?.state).toBe('afterApproval');
  });
});

describe('loadRanking', () => {
  // SAFETY: mutation check: logged the applicants under the allowlisted `credalent.assessment.ranked` key -> this test failed (the line contained "Sara")
  it('joins the ranking to the applicants by person id, and logs ids and counts, never a name or score', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'ranked', rubricVersionId: VERSION, rows: [ranked] });
    fake.rubric.mockResolvedValue(rubric(VERSION));
    const data = await loadRanking(JOB);
    expect(data).toMatchObject({ jobId: JOB, awaitingRubric: false, rows: [{ id: 'a1', score: { rank: 1 } }] });
    expect(data !== 'notFound' && data?.rows[0]?.score?.missing).toEqual(['Product judgement']);
    expect(fake.ranking).toHaveBeenCalledWith(ctx, JOB);
    const lines = write.mock.calls.map(([chunk]) => String(chunk));
    expect(lines.join('')).not.toMatch(/Sara|Product judgement/);
    const logged = lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l['msg'] === 'ranking listed');
    expect(logged).toMatchObject({
      jobId: JOB,
      'credalent.intake.applications': 1,
      'credalent.assessment.ranked': 1,
    });
  });

  it('names nothing from a scoring guide version other than the ranking’s', async () => {
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'ranked', rubricVersionId: VERSION, rows: [ranked] });
    fake.rubric.mockResolvedValue(rubric('0190d4a2-0000-7000-9000-000000000003'));
    const data = await loadRanking(JOB);
    expect(data !== 'notFound' && data?.rows[0]?.score?.missing).toEqual([]);
  });

  it('a job awaiting its scoring guide lists every applicant unscored, without reading the scoring guide', async () => {
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'awaiting_rubric' });
    fake.rubric.mockClear();
    expect(await loadRanking(JOB)).toEqual({
      jobId: JOB,
      awaitingRubric: true,
      rows: [{ id: 'a1', personId: 'p1', name: 'Sara Al Qahtani', stage: 'new', score: null }],
      bulkActions: ['compare', 'chooseForInterview', 'addToPack', 'requestEvidence'],
      packs: [],
      jobTitle: 'Senior AI Engineer',
    });
    expect(fake.rubric).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: dropped ForbiddenError from the catch -> this test failed (rejected instead of 'notFound')
  it("a job the member cannot see (intake's or assessment's refusal), or a malformed id, is not found", async () => {
    fake.list.mockRejectedValueOnce(new IntakeError('job_not_found'));
    expect(await loadRanking(JOB)).toBe('notFound');
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockRejectedValueOnce(new ForbiddenError());
    expect(await loadRanking(JOB)).toBe('notFound');
    fake.list.mockClear();
    expect(await loadRanking('not-a-uuid')).toBe('notFound');
    expect(fake.list).not.toHaveBeenCalled();
  });

  it('a recruiter gets each row’s duplicates: the merged count, and the possible duplicate with what a merge combines (AIV-P1-018)', async () => {
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'awaiting_rubric' });
    fake.detect.mockResolvedValueOnce([
      {
        personId: 'p1',
        possible: [{ personId: 'p0', displayName: 'Sara Al-Qahtani', reason: 'same_name' }],
        merged: [{ mergeId: 'm1', displayName: 'Sara Al Qahtani', mergedAt: at, automatic: true, undoable: true }],
      },
    ]);
    const side = (personId: string, displayName: string, stage: string) => ({
      personId,
      displayName,
      applications: [{ jobId: JOB, stage, sources: ['linkedin'] }],
      evidenceSources: 1,
    });
    fake.preview.mockResolvedValueOnce({
      survivor: side('p0', 'Sara Al-Qahtani', 'in_process'),
      merged: side('p1', 'Sara Al Qahtani', 'new'),
    });
    fake.jobs.mockResolvedValueOnce([{ id: JOB, title: 'Senior AI Engineer' }]);
    const data = await loadRanking(JOB);
    expect(fake.detect).toHaveBeenCalledWith(ctx, ['p1']);
    expect(fake.preview).toHaveBeenCalledWith(ctx, 'p0', 'p1');
    expect(data !== 'notFound' && data?.rows[0]?.duplicates).toEqual({
      personId: 'p1',
      mergedCount: 1,
      // Undo is for admins; this viewer is a recruiter.
      undo: null,
      possible: {
        personId: 'p0',
        name: 'Sara Al-Qahtani',
        reason: 'same_name',
        // The earlier record is on this job only: nothing to name (AIV-P1-284).
        from: null,
        survivor: {
          name: 'Sara Al-Qahtani',
          applications: [{ job: 'Senior AI Engineer', stage: 'in_process', sources: ['linkedin'], keepsStage: null }],
          evidenceSources: 1,
        },
        // Both applied to the job: the merged side says the survivor's stage remains.
        merged: {
          name: 'Sara Al Qahtani',
          applications: [{ job: 'Senior AI Engineer', stage: 'new', sources: ['linkedin'], keepsStage: 'in_process' }],
          evidenceSources: 1,
        },
      },
    });
  });

  it('the possible duplicate names another job the earlier record applied to, never this one (AIV-P1-284)', async () => {
    const QA = '0190d4a2-0000-7000-9000-000000002840';
    const HIDDEN = '0190d4a2-0000-7000-9000-000000002841';
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'awaiting_rubric' });
    fake.detect.mockResolvedValueOnce([
      {
        personId: 'p1',
        possible: [{ personId: 'p0', displayName: 'Sara Al-Qahtani', reason: 'same_name' }],
        merged: [],
      },
    ]);
    fake.preview.mockResolvedValueOnce({
      // This job first, then one this member cannot see, then QA Automation Engineer.
      survivor: {
        personId: 'p0',
        displayName: 'Sara Al-Qahtani',
        applications: applications(JOB, HIDDEN, QA),
        evidenceSources: 0,
      },
      merged: { personId: 'p1', displayName: 'Sara Al Qahtani', applications: applications(JOB), evidenceSources: 0 },
    });
    fake.jobs.mockResolvedValueOnce([
      { id: JOB, title: 'Senior AI Engineer' },
      { id: QA, title: 'QA Automation Engineer' },
    ]);
    const data = await loadRanking(JOB);
    expect(data !== 'notFound' && data?.rows[0]?.duplicates?.possible?.from).toBe('QA Automation Engineer');
  });

  // SAFETY: mutation check: removed the role check from duplicatesOf -> this test failed (detectDuplicates called)
  // SAFETY: mutation check: passed 'recruiter' instead of ctx.role to bulkActionsFor -> this test failed (bulkActions was ['compare'])
  it('a hiring owner or interviewer is never sent duplicates, nor offered a bulk action (AIV-P1-036)', async () => {
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'awaiting_rubric' });
    fake.detect.mockClear();
    ctx.role = 'interviewer';
    try {
      const data = await loadRanking(JOB);
      expect(data !== 'notFound' && data?.rows[0]?.duplicates).toBeUndefined();
      expect(data !== 'notFound' && data?.bulkActions).toEqual([]);
      expect(fake.detect).not.toHaveBeenCalled();
    } finally {
      ctx.role = 'recruiter';
    }
  });

  it('offers the undecided packs and marks their members "In shortlist pack" (AIV-P2-010)', async () => {
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'ranked', rubricVersionId: VERSION, rows: [ranked] });
    fake.rubric.mockResolvedValue(rubric(VERSION));
    fake.packs.mockResolvedValueOnce([
      { id: 'k1', name: 'Round 2 shortlist', status: 'ready', candidateIds: ['p1'] },
      { id: 'k0', name: 'Round 1 shortlist', status: 'decided', candidateIds: ['p9'] },
    ]);
    const data = await loadRanking(JOB);
    expect(data !== 'notFound' && data?.packs).toEqual([{ id: 'k1', name: 'Round 2 shortlist', candidateIds: ['p1'] }]);
    expect(data !== 'notFound' && data?.rows[0]?.inPack).toBe(true);
    expect(fake.packs).toHaveBeenCalledWith(ctx, JOB);
  });

  it("gives each row its application's current interview round, read from the member's interviews (AIV-P2-007)", async () => {
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'ranked', rubricVersionId: VERSION, rows: [ranked] });
    fake.rubric.mockResolvedValue(rubric(VERSION));
    const round1 = {
      id: 'i1',
      applicationId: 'a1',
      round: 1,
      roundName: null,
      roundFormat: null,
      status: 'scheduled',
      scheduledAt: new Date('2099-11-20T10:00:00.000Z'),
      createdAt: at,
    };
    fake.interviews.mockImplementation(async (_ctx, filter) => (filter === 'ongoing' ? [round1] : []));
    const data = await loadRanking(JOB);
    expect(data !== 'notFound' && data?.rows[0]?.interview).toEqual({
      id: 'i1',
      round: 1,
      roundName: null,
      status: 'scheduled',
      scheduledAt: '2099-11-20T10:00:00.000Z',
      today: false,
    });
    expect(fake.interviews.mock.calls.map(([, filter]) => filter)).toEqual(['ongoing', 'completed']);
    fake.interviews.mockReset();
    fake.interviews.mockResolvedValue([]);
  });

  // SAFETY: mutation check: read the packs for every role -> this test failed (listPacks called for an interviewer)
  it('a member with no pack action never reads the packs', async () => {
    fake.list.mockResolvedValue([sara]);
    fake.ranking.mockResolvedValue({ status: 'ranked', rubricVersionId: VERSION, rows: [ranked] });
    fake.rubric.mockResolvedValue(rubric(VERSION));
    fake.packs.mockClear();
    ctx.role = 'hiring_owner';
    try {
      const data = await loadRanking(JOB);
      expect(data !== 'notFound' && data?.packs).toBeUndefined();
      expect(fake.packs).not.toHaveBeenCalled();
    } finally {
      ctx.role = 'recruiter';
    }
  });

  it('any other failure reaches the error state', async () => {
    fake.list.mockRejectedValue(new Error('connection lost'));
    await expect(loadRanking(JOB)).rejects.toThrow('connection lost');
  });
});
