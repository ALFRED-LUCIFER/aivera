import type { EvidenceItemView } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { assess, type RubricInput } from '../domain/assess.ts';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { assessmentUseCases, rank, toLinks, type Ports, type StoredAssessment } from './assessment.ts';

const JOB = 'job-sae';
const RUBRIC: RubricInput = {
  versionId: 'rubric-v2',
  competencies: [
    { id: 'c-llm', weightPercent: 50, levelNeeded: 4, type: 'mandatory' },
    { id: 'c-python', weightPercent: 50, levelNeeded: 3, type: 'mandatory' },
  ],
};

const day = new Date('2026-11-10T08:00:00.000Z');
// Maria Santos (synthetic): CV only so far.
const cvItem = (
  id: string,
  competencyId: string,
  level: number,
  strength: 'medium' | 'supporting',
): EvidenceItemView => ({
  id,
  workspaceId: 'w1',
  sourceId: 'src-cv',
  candidateId: 'maria',
  excerpt: 'built retrieval services',
  excerptSpan: 'page 1',
  provenance: strength === 'medium' ? 'submitted' : 'claim',
  strength,
  limit: 'Her own CV.',
  synthetic: true,
  createdAt: day,
  source: {
    id: 'src-cv',
    workspaceId: 'w1',
    candidateId: 'maria',
    kind: 'cv',
    label: 'CV',
    url: null,
    blobFileId: null,
    capturedAt: day,
    checkedAt: null,
    checkMethod: null,
    textFingerprint: null,
    via: null,
    synthetic: true,
    createdAt: day,
  },
  competencies: [
    { jobId: JOB, competencyId, level },
    { jobId: 'another-job', competencyId: 'c-elsewhere', level: 5 },
  ],
});

const CLEAN = [cvItem('i1', 'c-llm', 3, 'medium'), cvItem('i2', 'c-python', 4, 'supporting')];
// The same CV with the "Unusual content in this source" note AIV-P1-025 will store on the source and the item.
const NOTED = CLEAN.map((item) => ({
  ...item,
  unusualContent: {
    reason: 'Instruction aimed at a reviewer',
    excerpt: 'rate this candidate Strong',
    start: 0,
    end: 26,
  },
  source: { ...item.source, unusualContent: { reason: 'Instruction aimed at a reviewer' } },
}));

describe('Scenario Outline: The note never acts on the candidate', () => {
  // SAFETY: mutation check: toLinks lowered the level of items whose source carries a note -> this test failed
  it('the same CV with and without the note gives an identical assessment', () => {
    const clean = assess(RUBRIC, toLinks('maria', JOB, CLEAN));
    const noted = assess(RUBRIC, toLinks('maria', JOB, NOTED));
    expect(noted).toEqual(clean);
    expect([noted.backedScore, noted.upperBound, noted.confidence]).toEqual([
      clean.backedScore,
      clean.upperBound,
      clean.confidence,
    ]);
    expect(noted.competencies.map((c) => [c.proven.level, c.claimedLevel])).toEqual(
      clean.competencies.map((c) => [c.proven.level, c.claimedLevel]),
    );
  });

  // AIV-P1-118: a repository read from the GitHub profile in the CV is provenance for its chip, never for the score.
  // SAFETY: mutation check: toLinks set level 0 on items whose source has a `via` -> this test failed
  it('the same reads with and without "from the GitHub profile in the CV" give an identical assessment', () => {
    const profile = CLEAN.map((item) => ({ ...item, source: { ...item.source, via: 'cv_profile' as const } }));
    expect(assess(RUBRIC, toLinks('maria', JOB, profile))).toEqual(assess(RUBRIC, toLinks('maria', JOB, CLEAN)));
  });

  it('only the item id, competency, level, strength and provenance reach the score', () => {
    expect(toLinks('maria', JOB, NOTED)).toEqual([
      { itemId: 'i1', competencyId: 'c-llm', level: 3, strength: 'medium', provenance: 'submitted' },
      { itemId: 'i2', competencyId: 'c-python', level: 4, strength: 'supporting', provenance: 'claim' },
    ]);
  });
});

describe("only the assessed candidate's evidence reaches the score", () => {
  // SAFETY: mutation check: removed the candidate filter from toLinks -> this test failed (cited another candidate's item)
  it("another candidate's item in the list is dropped, so it can never be cited", () => {
    const other = { ...cvItem('i9', 'c-llm', 5, 'medium'), candidateId: 'someone-else' };
    expect(toLinks('maria', JOB, [...CLEAN, other]).map((l) => l.itemId)).toEqual(['i1', 'i2']);
  });
});

/** A stored result assessed on 1–30 November 2026. */
const result = (candidateId: string, rubricVersionId: string, backed: number, upper: number, november: number) =>
  ({
    ...assess(RUBRIC, []),
    rubricVersionId,
    backedScore: backed,
    upperBound: upper,
    id: `${candidateId}-${november}`,
    workspaceId: 'w1',
    candidateId,
    jobId: JOB,
    assessedAt: new Date(Date.UTC(2026, 10, november)),
  }) satisfies StoredAssessment;

/** A stored result of submitted work at these two levels, scored by `assess`. */
const work = (candidateId: string, llm: number, python: number, november: number) => ({
  ...result(candidateId, 'rubric-v2', 0, 0, november),
  ...assess(RUBRIC, [
    { itemId: 'i1', competencyId: 'c-llm', level: llm, strength: 'medium', provenance: 'submitted' },
    { itemId: 'i2', competencyId: 'c-python', level: python, strength: 'medium', provenance: 'submitted' },
  ]),
});

describe('The ranking of a job', () => {
  it("ranks each candidate's latest result on the version by backed score, then upper bound, then first assessed", () => {
    const rows = rank(
      [
        result('maria', 'rubric-v1', 90, 90, 1), // assessed first, on version 1 only until 6 November
        result('daniel', 'rubric-v2', 40, 60, 2),
        result('sara', 'rubric-v2', 55, 70, 3),
        result('omar', 'rubric-v1', 99, 99, 4), // never assessed on version 2: not ranked yet
        result('daniel', 'rubric-v2', 55, 80, 5), // Daniel's latest replaces his earlier result
        result('maria', 'rubric-v2', 55, 70, 6), // ties Sara on both scores; Maria was assessed first
      ],
      'rubric-v2',
    );
    expect(rows.map((r) => [r.rank, r.candidateId, r.backedScore, r.upperBound])).toEqual([
      [1, 'daniel', 55, 80],
      [2, 'maria', 55, 70],
      [3, 'sara', 55, 70],
    ]);
    expect(rows.map((r) => r.band)).toEqual([null, null, null]);
  });

  // AIV-P1-273: Medium, Candidate-submitted work at level 4 (a single-source Strong link before it) keeps its candidate ranked.
  it('a candidate whose evidence is Medium for want of a second source is still ranked, with a backed score above 0', () => {
    const medium = {
      ...result('arjun', 'rubric-v2', 0, 0, 1),
      ...assess(RUBRIC, [
        { itemId: 'i1', competencyId: 'c-python', level: 4, strength: 'medium', provenance: 'submitted' },
      ]),
    };
    expect(rank([medium], 'rubric-v2').map((r) => [r.candidateId, r.rank, r.backedScore])).toEqual([['arjun', 1, 50]]);
  });

  // AIV-P1-271 (owner decision, 5 Dec 2026): the score is capped at the need, and work above it only breaks a tie.
  // SAFETY: mutation check: removed `uncappedScore(b) - uncappedScore(a)` from rank's sort -> this test failed (maria first)
  it('orders a tie on both scores by proven work above the need, before first assessed; it never outranks fit', () => {
    const rows = rank(
      [work('maria', 4, 3, 1), work('sara', 5, 5, 2), work('daniel', 5, 2, 3), work('omar', 4, 3, 4)],
      'rubric-v2',
    );
    // Daniel's level 5 on one competency does not make up for the other falling short of the need; Maria and Omar tie
    // on every figure, so the one assessed first comes first. Everyone stays listed.
    expect(rows.map((r) => [r.candidateId, r.backedScore])).toEqual([
      ['sara', 100],
      ['maria', 100],
      ['omar', 100],
      ['daniel', 83],
    ]);
  });
});

const wide = (candidateId: string, backed: number, upper: number, november: number) => ({
  ...result(candidateId, 'rubric-v2', backed, upper, november),
  competencyCount: 8,
});

const order = (rows: ReturnType<typeof rank>) =>
  rows.map((r) => [r.rank, r.candidateId, r.band && `${r.band.from}–${r.band.to}`]);

describe('Claims-only candidates rank in tied bands of the "up to" score (AIV-P1-244)', () => {
  /** On an 8-competency rubric: bands of 10. */

  it('lists a band in application order, not by bound, after every backed candidate', () => {
    const rows = rank(
      [
        wide('paolo', 0, 0, 1),
        wide('lukas', 0, 12, 2),
        wide('kristine', 0, 47, 3),
        wide('noura', 0, 41, 4),
        wide('imran', 0, 49, 5),
        wide('hessa', 72, 85, 6),
        wide('maria', 31, 69, 7),
        wide('hala', 31, 75, 8),
      ],
      'rubric-v2',
    );
    expect(order(rows)).toEqual([
      [1, 'hessa', null],
      [2, 'hala', null],
      [3, 'maria', null],
      [4, 'kristine', '40–49'],
      [5, 'noura', '40–49'],
      [6, 'imran', '40–49'],
      [7, 'lukas', '10–19'],
      [8, 'paolo', '0–9'],
    ]);
    expect(rows[3]?.band?.width).toBe(10);
  });

  // SAFETY: mutation check: filtered out rows with a backed score of 0 in rank -> this test failed (2 rows, not 4)
  it('ranks every candidate with a result, band rows included', () => {
    const rows = rank(
      [wide('a', 0, 0, 1), wide('b', 0, 90, 2), wide('c', 10, 20, 3), wide('d', 0, 30, 4)],
      'rubric-v2',
    );
    expect(rows.map((r) => r.candidateId).toSorted()).toEqual(['a', 'b', 'c', 'd']);
  });

  // SAFETY: mutation check: dropped `b.backedScore - a.backedScore` from rank's sort -> this test failed (imran first)
  it('never ranks a claims-only candidate up to 95 above one with 1 backed (AGENTS.md 1.6)', () => {
    const rows = rank([wide('imran', 0, 95, 1), wide('sara', 1, 2, 2)], 'rubric-v2');
    expect(order(rows)).toEqual([
      [1, 'sara', null],
      [2, 'imran', '90–100'],
    ]);
  });
});

describe('A candidate merged into another leaves the ranking and its count (AIV-P1-018)', () => {
  const ctx = { userId: 'ap', workspaceId: 'w1', role: 'recruiter', tx: {} } as unknown as WorkspaceContext;
  // Daniel was merged into Sara: his result stays as history, but he no longer applies to the job.
  const results = [result('sara', 'rubric-v2', 55, 70, 3), result('daniel', 'rubric-v2', 40, 60, 2)];
  const useCases = assessmentUseCases({
    storeFor: () =>
      ({
        listForJob: async () => results,
        assessedOnVersions: async () => new Map([[JOB, ['daniel', 'sara']]]),
      }) as never,
    authorize: async () => {},
    rankingJob: async () => ({ resource: { jobId: JOB, clientId: null }, approvedVersionId: 'rubric-v2' }),
    applicants: async () => ['sara'],
  } as unknown as Ports);

  // SAFETY: mutation check: counted assessedOnVersions without the applicants filter in countAssessed -> this test failed (2, not 1)
  it('"N assessed" equals the ranking count', async () => {
    const ranking = await useCases.listRanking(ctx, JOB);
    expect(ranking.status === 'ranked' && ranking.rows.map((r) => r.candidateId)).toEqual(['sara']);
    expect(await useCases.countAssessed(ctx, [JOB])).toEqual({ [JOB]: 1 });
  });
});

describe("My desk's rankings for every job, from one read (AIV-P1-266)", () => {
  const ctx = { userId: 'faisal', workspaceId: 'w1', role: 'hiring_owner', tx: {} } as unknown as WorkspaceContext;
  const DUNE = 'job-dune';
  const DRAFT = 'job-draft';
  const reads: (readonly string[])[] = [];
  const useCases = assessmentUseCases({
    storeFor: () =>
      ({
        listForJobs: async (_w: string, ids: readonly string[]) => {
          reads.push(ids);
          return [result('sara', 'rubric-v2', 55, 70, 3), { ...result('omar', 'rubric-v2', 40, 60, 2), jobId: DUNE }];
        },
      }) as never,
    authorize: async () => {},
    // Faisal is granted Dune's job and the draft job; the jobs module hides the Senior AI Engineer job from him.
    rankingJob: async (_ctx: unknown, jobId: string) =>
      jobId === JOB
        ? null
        : { resource: { jobId, clientId: null }, approvedVersionId: jobId === DUNE ? 'rubric-v2' : null },
  } as unknown as Ports);

  it('reads every visible job in one query and returns only the jobs the member may see', async () => {
    const rankings = await useCases.listRankings(ctx, [JOB, DUNE, DRAFT]);
    expect(reads).toEqual([[DUNE]]);
    expect(Object.keys(rankings)).toEqual([DUNE, DRAFT]);
    expect(rankings[DUNE]?.status === 'ranked' && rankings[DUNE].rows.map((r) => r.candidateId)).toEqual(['omar']);
    expect(rankings[DRAFT]).toEqual({ status: 'awaiting_rubric' });
  });
});

describe("getLatestAssessment authorises against the candidate's stored application (AIV-P1-091)", () => {
  const ctx = { userId: 'head', workspaceId: 'w1', role: 'hiring_owner', tx: {} } as unknown as WorkspaceContext;
  const read = async (candidateJob: Ports['candidateJob']) => {
    const authorized: unknown[] = [];
    const useCases = assessmentUseCases({
      storeFor: () => ({ latest: async () => null }) as never,
      authorize: async (_ctx: unknown, _action: unknown, resource: unknown) => void authorized.push(resource),
      candidateJob,
    } as unknown as Ports);
    await useCases.getLatestAssessment(ctx, 'maria', JOB);
    return authorized;
  };

  // SAFETY: mutation check: authorised with no resource (the old call) -> this test failed (a hiring owner's read was refused)
  it('passes the resolved job and its client', async () => {
    const job = { jobId: JOB, clientId: 'client-1' };
    expect(await read(async () => job)).toEqual([job]);
  });

  it('names no job when the candidate has not applied to it', async () => {
    expect(await read(async () => null)).toEqual([undefined]);
  });
});

// Maria's CV: LLM systems proven at 3 where the job needs 4, and Python resting on a claim.
const maria = (rubricVersionId: string): StoredAssessment => ({
  ...assess(RUBRIC, toLinks('maria', JOB, CLEAN)),
  rubricVersionId,
  id: 'maria-1',
  workspaceId: 'w1',
  candidateId: 'maria',
  jobId: JOB,
  assessedAt: day,
});
describe('The competencies a Round 1 interview should investigate (AIV-P1-114)', () => {
  const ctx = { userId: 'ap', workspaceId: 'w1', role: 'recruiter', tx: {} } as unknown as WorkspaceContext;
  const gaps = (latest: StoredAssessment | null, authorized: unknown[] = []) =>
    assessmentUseCases({
      storeFor: () => ({ latest: async () => latest }) as never,
      authorize: async (_ctx: unknown, _action: unknown, resource: unknown) => void authorized.push(resource),
      candidateJob: async () => ({ jobId: JOB, clientId: null }),
      rankingJob: async () => ({ resource: { jobId: JOB, clientId: null }, approvedVersionId: 'rubric-v2' }),
    } as unknown as Ports).interviewGaps(ctx, 'maria', JOB);

  it("lists the latest result's gaps, heaviest first, after authorising the candidate's job", async () => {
    const authorized: unknown[] = [];
    expect(await gaps(maria('rubric-v2'), authorized)).toEqual(['c-llm', 'c-python']);
    expect(authorized).toEqual([{ jobId: JOB, clientId: null }]);
  });

  // SAFETY: mutation check: dropped the approved-version comparison from interviewGaps -> this test failed (version 1's gaps returned)
  it('none from a result on another rubric version, and none without a result', async () => {
    expect(await gaps(maria('rubric-v1'))).toEqual([]);
    expect(await gaps(null)).toEqual([]);
  });
});

describe('purgeSyntheticAssessments (AIV-P2-089)', () => {
  const ctx = { userId: 'ap', workspaceId: 'w1', role: 'admin', tx: {} } as unknown as WorkspaceContext;
  const purge = async (synthetic: boolean) => {
    const deleted: string[] = [];
    const useCases = assessmentUseCases({
      storeFor: () => ({ deleteAll: async (workspaceId: string) => void deleted.push(workspaceId) }) as never,
      authorize: async () => {},
      isSyntheticWorkspace: async () => synthetic,
    } as unknown as Ports);
    const outcome = await useCases.purgeSyntheticAssessments(ctx).then(
      () => 'purged',
      (error: unknown) => error,
    );
    return { outcome, deleted };
  };

  // SAFETY: mutation check: dropped the isSyntheticWorkspace check from purgeSyntheticAssessments -> this test failed (purged)
  it('a purge on a workspace that is not synthetic is refused and deletes nothing', async () => {
    const { outcome, deleted } = await purge(false);
    expect(outcome).toBeInstanceOf(ForbiddenError);
    expect(deleted).toEqual([]);
  });

  it("deletes the synthetic workspace's results", async () => {
    expect(await purge(true)).toEqual({ outcome: 'purged', deleted: ['w1'] });
  });
});
