import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCompare } from './loadCompare.ts';

// AIV-P1-047, AIV-P1-265: the comparison's read, with the workspace context, jobs, intake and assessment faked; the page
// runs against PostgreSQL in tests/e2e/src/compare.spec.ts. Synthetic cast and ids only.
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const SARA = '0190d4a2-0000-7000-8000-00000000c001';
const HUDA = '0190d4a2-0000-7000-8000-00000000c003';
const NEW = '0190d4a2-0000-7000-8000-00000000c009';
// Not among this job's applicants. Another job's applicant and a person nobody has take the same path: the only
// test is membership of this job's applicant list.
const ELSEWHERE = '0190d4a2-0000-7000-8000-00000000c0ff';
const VERSION = '0190d4a2-0000-7000-9000-000000000002';
const ctx = { userId: 'u1', workspaceId: '0190d4a2-0000-7000-8000-000000000001', role: 'recruiter', tx: {} };
const fake = vi.hoisted(() => ({
  job: vi.fn(),
  list: vi.fn(),
  ranking: vi.fn(),
  rubric: vi.fn(),
  packs: vi.fn(),
  client: vi.fn(),
}));
vi.mock('@/server/flags', () => ({ enabledFlags: () => new Set() }));
vi.mock('@/server/decisions', () => ({ getDecisions: () => ({ listPacks: fake.packs }) }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
  clientName: fake.client,
}));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({ getJob: fake.job }),
  getApprovedRubricReads: () => ({ approvedRubric: fake.rubric }),
}));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listApplicationsForJob: fake.list }) }));
vi.mock('@/server/assessment', () => ({
  getAssessment: () => ({ listRanking: fake.ranking }),
}));

const applicant = (personId: string, applicationId: string, displayName: string) => ({
  applicationId,
  personId,
  displayName,
  stage: 'new',
});
const skill = (competencyId: string, proven: number, claimed = proven) => ({
  competencyId,
  weightPercent: competencyId === 'llm' ? 25 : 10,
  levelNeeded: competencyId === 'llm' ? 4 : 2,
  proven,
  claimed,
});

const assessed = () => {
  fake.job.mockResolvedValue({ id: JOB, title: 'Senior AI Engineer', clientId: 'client-1' });
  fake.client.mockResolvedValue('Falcon Pay');
  fake.list.mockResolvedValue([
    applicant(SARA, 'a1', 'Sara Al Qahtani'),
    applicant(HUDA, 'a3', 'Huda Al Mansoori'),
    applicant(NEW, 'a9', 'Huda Rahman'),
  ]);
  fake.ranking.mockResolvedValue({
    status: 'ranked',
    rubricVersionId: VERSION,
    rows: [
      {
        candidateId: SARA,
        rank: 1,
        backedScore: 68,
        upperBound: 84,
        verifiedScore: 34,
        missingCritical: [],
        gaps: [],
        cited: null,
        skills: [skill('llm', 5), skill('arabic', 0, 3)],
      },
      {
        candidateId: HUDA,
        rank: 3,
        backedScore: 61,
        upperBound: 82,
        verifiedScore: 61,
        missingCritical: [],
        gaps: [],
        cited: null,
        skills: [skill('llm', 3), skill('arabic', 5)],
      },
    ],
  });
  fake.rubric.mockResolvedValue({
    id: VERSION,
    competencies: [
      { id: 'arabic', name: 'Arabic and bilingual NLP', weightPercent: 10, levelNeeded: 2 },
      { id: 'llm', name: 'LLM systems in production', weightPercent: 25, levelNeeded: 4 },
    ],
  });
  fake.packs.mockResolvedValue([]);
};
const saraRow = { id: 'a1', personId: SARA, name: 'Sara Al Qahtani', stage: 'new' };

afterEach(() => {
  vi.resetAllMocks();
  ctx.role = 'recruiter';
});

describe('loadCompare', () => {
  it('Scenario: the candidates in rank order, as the ranking shows them, on the rubric’s skills heaviest first', async () => {
    assessed();
    // Ticked Huda first: the columns still follow the ranking.
    expect(await loadCompare(JOB, `${HUDA},${SARA}`)).toEqual({
      status: 'ready',
      preparedAt: expect.any(Date),
      jobId: JOB,
      jobTitle: 'Senior AI Engineer',
      selectionHref: `/app/jobs/${JOB}/candidates?selected=a3,a1`,
      client: 'Falcon Pay',
      // No pack yet: a recruiter may add the compared candidates to one.
      packs: [],
      rows: [
        { competencyId: 'llm', name: 'LLM systems in production', weightPercent: 25, needed: 4 },
        { competencyId: 'arabic', name: 'Arabic and bilingual NLP', weightPercent: 10, needed: 2 },
      ],
      candidates: [
        expect.objectContaining({
          ...saraRow,
          score: expect.objectContaining({
            backedScore: 68,
            verifiedScore: 34,
            // A claim stays a claim: proven 0, claimed 3 (AGENTS.md 1.6).
            skills: [
              { name: 'LLM systems in production', weightPercent: 25, levelNeeded: 4, proven: 5, claimed: 5 },
              { name: 'Arabic and bilingual NLP', weightPercent: 10, levelNeeded: 2, proven: 0, claimed: 3 },
            ],
          }),
        }),
        expect.objectContaining({ id: 'a3', personId: HUDA, score: expect.objectContaining({ backedScore: 61 }) }),
      ],
    });
    expect(fake.client).toHaveBeenCalledWith(ctx, 'client-1');
  });

  it('keeps a ticked candidate who is not scored yet, last, with no score', async () => {
    assessed();
    const compare = await loadCompare(JOB, `${NEW},${SARA}`);
    expect(compare).toMatchObject({
      status: 'ready',
      candidates: [{ personId: SARA }, { id: 'a9', personId: NEW, name: 'Huda Rahman', score: null }],
    });
  });

  // SAFETY: mutation check: removed the notOnJob return from loadCompare -> this test failed (the ranking was read)
  it('Scenario: Candidates from another job: no comparison, and nothing about anyone is read', async () => {
    assessed();
    expect(await loadCompare(JOB, `${SARA},${ELSEWHERE}`)).toEqual({
      status: 'notOnJob',
      jobId: JOB,
      jobTitle: 'Senior AI Engineer',
      selectionHref: `/app/jobs/${JOB}/candidates?selected=a1`,
    });
    for (const read of [fake.ranking, fake.rubric, fake.packs]) expect(read).not.toHaveBeenCalled();
  });

  it('Scenario: One candidate: asks for more, keeping the one ticked', async () => {
    assessed();
    expect(await loadCompare(JOB, SARA)).toMatchObject({
      status: 'tooFew',
      selectionHref: `/app/jobs/${JOB}/candidates?selected=a1`,
    });
    expect(await loadCompare(JOB, undefined)).toMatchObject({ status: 'tooFew' });
    expect(fake.ranking).not.toHaveBeenCalled();
  });

  it('Scenario Outline: Two to ten candidates: ten compare, eleven ask for 2 to 10 and compare nobody', async () => {
    assessed();
    const ids = Array.from({ length: 11 }, (_, i) => `0190d4a2-0000-7000-8000-0000000001${String(i).padStart(2, '0')}`);
    fake.list.mockResolvedValue(ids.map((id, i) => applicant(id, `a${i}`, `Synthetic applicant ${i}`)));
    expect(await loadCompare(JOB, ids.slice(0, 10).join())).toMatchObject({
      status: 'ready',
      candidates: expect.arrayContaining([expect.objectContaining({ personId: ids[9] })]),
    });
    fake.ranking.mockClear();
    expect(await loadCompare(JOB, ids.join())).toMatchObject({ status: 'tooFew' });
    expect(fake.ranking).not.toHaveBeenCalled();
  });

  it('shows nothing to compare before a scoring guide version is approved', async () => {
    assessed();
    fake.ranking.mockResolvedValue({ status: 'awaiting_rubric' });
    expect(await loadCompare(JOB, `${SARA},${HUDA}`)).toMatchObject({
      status: 'ready',
      rows: [],
      candidates: [
        { personId: SARA, score: null },
        { personId: HUDA, score: null },
      ],
    });
    expect(fake.rubric).not.toHaveBeenCalled();
  });

  it('hands the undecided packs to a member who may add', async () => {
    assessed();
    fake.packs.mockResolvedValue([
      { id: 'pack-1', name: 'Shortlist', status: 'ready', candidateIds: [SARA] },
      { id: 'pack-0', name: 'Decided', status: 'decided', candidateIds: [HUDA] },
    ]);
    expect(await loadCompare(JOB, `${SARA},${HUDA}`)).toMatchObject({
      packs: [{ id: 'pack-1', name: 'Shortlist', candidateIds: [SARA] }],
    });
  });

  // SAFETY: mutation check: `mayAdd` forced to true in loadCompare -> this test failed (a hiring owner was handed the pack action)
  it('hands no pack action to a hiring owner or an interviewer, and reads no pack for them', async () => {
    assessed();
    for (const role of ['hiring_owner', 'interviewer']) {
      ctx.role = role;
      fake.packs.mockClear();
      expect(await loadCompare(JOB, `${SARA},${HUDA}`)).toMatchObject({ packs: null });
      expect(fake.packs).not.toHaveBeenCalled();
    }
  });

  it('is not found for a malformed job id or id list, before any read', async () => {
    expect(await loadCompare('senior-ai-engineer', SARA)).toBe('notFound');
    expect(await loadCompare(JOB, 'sara,huda')).toBe('notFound');
    expect(fake.job).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: read the applicants before the job check -> this test failed (intake was called)
  it('is forbidden for a hiring owner not granted the job, and not found for a recruiter, reading nothing more', async () => {
    fake.job.mockResolvedValue(null);
    expect(await loadCompare(JOB, `${SARA},${HUDA}`)).toBe('notFound');
    ctx.role = 'hiring_owner';
    expect(await loadCompare(JOB, `${SARA},${HUDA}`)).toBe('forbidden');
    expect(fake.list).not.toHaveBeenCalled();
  });
});
