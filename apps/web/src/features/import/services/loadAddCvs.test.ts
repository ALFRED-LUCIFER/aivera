import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadAddCvs } from './loadAddCvs.ts';

// AIV-P1-267: the Add CVs read, with the workspace context and the module contracts faked. Synthetic cast and ids only.
const ctx = { userId: 'u1', workspaceId: '0190d4a2-0000-7000-8000-000000000001', role: 'recruiter', tx: {} };
const JOB = '0190d4a2-0000-7000-9000-000000000267';
const fake = vi.hoisted(() => ({
  workspace: vi.fn(),
  applicants: vi.fn(),
  ranking: vi.fn(),
  cvs: vi.fn(),
  rubric: vi.fn(),
  order: [] as string[],
}));
vi.mock('@/server/workspace', () => ({ inActiveWorkspace: fake.workspace }));
vi.mock('@/server/intake', () => ({
  getIntake: () => ({
    listApplicationsForJob: (...a: unknown[]) => (fake.order.push('intake'), fake.applicants(...a)),
  }),
}));
vi.mock('@/server/assessment', () => ({
  getAssessment: () => ({ listRanking: (...a: unknown[]) => (fake.order.push('ranking'), fake.ranking(...a)) }),
}));
vi.mock('@/server/evidence', () => ({
  getEvidence: () => ({ listCvStatuses: (...a: unknown[]) => (fake.order.push('cvs'), fake.cvs(...a)) }),
}));
vi.mock('@/server/jobs', () => ({
  getApprovedRubricReads: () => ({
    approvedRubric: (...a: unknown[]) => (fake.order.push('rubric'), fake.rubric(...a)),
  }),
}));

const received = new Date('2026-12-05T08:00:00.000Z');
const applicant = (personId: string, displayName: string) => ({
  applicationId: `a-${personId}`,
  personId,
  displayName,
  stage: 'new',
  receivedAt: received,
  source: 'linkedin',
});

afterEach(() => {
  vi.clearAllMocks();
  fake.order.length = 0;
});

describe('loadAddCvs', () => {
  it('reads the scoring guide only after the ranking authorised the job, and counts one CV per person', async () => {
    fake.workspace.mockImplementation(async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }));
    // Sara applied twice (a merged duplicate): one person, one CV.
    fake.applicants.mockResolvedValue([
      applicant('p-sara', 'Sara Al Qahtani'),
      applicant('p-sara', 'Sara Al Qahtani'),
      applicant('p-arjun', 'Arjun Menon'),
    ]);
    fake.ranking.mockResolvedValue({ status: 'awaiting_rubric' });
    fake.cvs.mockResolvedValue([
      { candidateId: 'p-sara', cv: { sourceId: 's', fileId: 'f', status: 'pending' }, mappingFailed: null },
      { candidateId: 'p-arjun', cv: { sourceId: 's2', fileId: 'f2', status: 'unreadable' }, mappingFailed: null },
    ]);
    fake.rubric.mockResolvedValue(null);
    const view = await loadAddCvs(JOB);
    expect(fake.order.indexOf('rubric')).toBeGreaterThan(fake.order.indexOf('ranking'));
    expect(fake.cvs.mock.calls[0]?.[1]).toBe(JOB);
    expect(fake.cvs.mock.calls[0]?.[2]).toEqual(['p-sara', 'p-arjun']);
    expect(view).toMatchObject({
      stage: 'waiting',
      awaitingRubric: true,
      skills: null,
      received: 2,
      assessed: 0,
      needLook: 1,
    });
  });

  it('an applicant with no CV on record long after arriving does not hold the page on "Reading"', async () => {
    fake.workspace.mockImplementation(async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }));
    fake.applicants.mockResolvedValue([applicant('p-sara', 'Sara Al Qahtani'), applicant('p-youssef', 'Youssef Aziz')]);
    fake.ranking.mockResolvedValue({
      status: 'ranked',
      rubricVersionId: 'r1',
      rows: [
        {
          candidateId: 'p-sara',
          rank: 1,
          backedScore: 68,
          upperBound: 84,
          verifiedScore: 20,
          meetsNeed: 4,
          competencyCount: 6,
          confidence: 'High',
          skills: [],
          missingCritical: [],
          gaps: [],
          cited: null,
          band: null,
          assessedAt: new Date('2026-12-05T08:05:00.000Z'),
        },
      ],
    });
    fake.cvs.mockResolvedValue([]);
    fake.rubric.mockResolvedValue({ id: 'r1', competencies: [1, 2, 3, 4, 5, 6] });
    expect(await loadAddCvs(JOB)).toMatchObject({ stage: 'done', received: 2, assessed: 1, skills: 6 });
  });

  it('is null with no workspace', async () => {
    fake.workspace.mockResolvedValue(null);
    expect(await loadAddCvs(JOB)).toBeNull();
  });
});
