import type { WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it } from 'vitest';
import { assess, withoutVerified, type RubricInput } from '../domain/assess.ts';
import type { AssessmentStore, StoredAssessment } from './assessment.ts';
import { scoreChangeUseCases, type ScoreChangePorts } from './scoreChange.ts';

// AIV-P1-117: the preview over faked ports; the database scenarios are in tests/integration/src/score-change.test.ts.
const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const [PYTHON, RETRIEVAL, INTERVIEW] = [id(1), id(2), id(3)] as const;
const RUBRIC: RubricInput = {
  versionId: id(4),
  competencies: [
    { id: PYTHON, weightPercent: 60, levelNeeded: 4, type: 'mandatory' },
    { id: RETRIEVAL, weightPercent: 40, levelNeeded: 3, type: 'mandatory' },
  ],
};
const SNAPSHOT: StoredAssessment = {
  ...assess(RUBRIC, []),
  id: id(5),
  workspaceId: 'w1',
  candidateId: id(6),
  jobId: id(7),
  assessedAt: new Date('2026-11-24T09:00:00.000Z'),
};
const ctx = { workspaceId: 'w1', userId: id(8), role: 'recruiter', tx: {} } as unknown as WorkspaceContext;

const useCases = scoreChangeUseCases({
  storeFor: () =>
    ({
      byId: async () => SNAPSHOT,
      latest: async () => SNAPSHOT,
      interviewChanges: async () => [],
    }) as unknown as AssessmentStore,
  authorize: async () => undefined,
  candidateJob: async () => null,
  evidenceForJob: async () => [],
  interviewOf: async () => ({
    candidateId: SNAPSHOT.candidateId,
    jobId: SNAPSHOT.jobId,
    competencyIds: [PYTHON, RETRIEVAL],
    status: 'completed',
  }),
} as unknown as ScoreChangePorts);

describe('Scenario: Preview shows the strength and backed score before and after', () => {
  // The interview summary (AIV-P1-115) and the scorecard send their changes in their own order.
  // Mutation check: hashed the changes in the caller's order (the sort removed) -> this test failed (two preview ids)
  it('names one preview whatever order the changes come in', async () => {
    const python = { competencyId: PYTHON, rating: 'clearly_shown' } as const;
    const retrieval = { competencyId: RETRIEVAL, rating: 'strongly_shown' } as const;
    const preview = (changes: (typeof python | typeof retrieval)[]) =>
      useCases.previewScoreChange(ctx, { assessmentId: SNAPSHOT.id, interviewId: INTERVIEW, changes });
    const [one, other] = await Promise.all([preview([python, retrieval]), preview([retrieval, python])]);
    expect(other.previewId).toBe(one.previewId);
    expect(other.backedScore).toEqual(one.backedScore);
  });
});

// AIV-P1-263: a snapshot stored before verified levels were kept still previews until the backfill re-assesses it.
describe('A snapshot stored before verified levels, or under the earlier formula', () => {
  const ports = (snapshot: StoredAssessment) =>
    scoreChangeUseCases({
      storeFor: () =>
        ({
          byId: async () => snapshot,
          latest: async () => snapshot,
          interviewChanges: async () => [],
        }) as unknown as AssessmentStore,
      authorize: async () => undefined,
      candidateJob: async () => null,
      evidenceForJob: async () => [],
      interviewOf: async () => ({
        candidateId: snapshot.candidateId,
        jobId: snapshot.jobId,
        competencyIds: [PYTHON],
        status: 'completed',
      }),
    } as unknown as ScoreChangePorts);
  const changes = [{ competencyId: PYTHON, rating: 'clearly_shown' } as const];
  const input = { assessmentId: SNAPSHOT.id, interviewId: INTERVIEW, changes };

  it('previews as before, and refuses only when its levels differ', async () => {
    const legacy = { ...SNAPSHOT, ...withoutVerified(SNAPSHOT) };
    // Mutation check: the legacy branch removed -> this expectation failed (not_yet_scored).
    await expect(ports(legacy).previewScoreChange(ctx, input)).resolves.toMatchObject({ assessmentId: SNAPSHOT.id });
    // A legacy snapshot whose levels differ is still refused: only the missing verified levels are ignored.
    const moved = { ...legacy, meetsNeed: legacy.meetsNeed + 1 };
    await expect(ports(moved).previewScoreChange(ctx, input)).rejects.toThrow();
  });

  // 5 Dec 2026: scores stored under the formula before the cap at the level needed differ from today's for the same
  // levels; the scorecard still previews, in today's scores, until the candidate's next assessment stores them.
  // SAFETY: mutation check: compared the scores too (`unscored` removed) -> this test failed (not_yet_scored)
  it("a snapshot whose scores are the earlier formula's still previews; unscored evidence is still refused", async () => {
    const earlier = { ...SNAPSHOT, backedScore: SNAPSHOT.backedScore + 7, upperBound: SNAPSHOT.upperBound + 7 };
    const preview = await ports(earlier).previewScoreChange(ctx, input);
    expect(preview.backedScore.from).toBe(SNAPSHOT.backedScore);
    const unscoredEvidence = { ...earlier, missingCritical: [...earlier.missingCritical, 'c-unscored'] };
    await expect(ports(unscoredEvidence).previewScoreChange(ctx, input)).rejects.toThrow();
  });

  // SAFETY: mutation check: audited `before.backedScore` (today's formula) in place of the stored row's -> this test failed
  it("audits the score the stored snapshot holds, never today's formula for it", async () => {
    const earlier = { ...SNAPSHOT, backedScore: SNAPSHOT.backedScore + 7, upperBound: SNAPSHOT.upperBound + 7 };
    const audited: { before: { resultId: string; backedScore: number }; after: { backedScore: number } }[] = [];
    const apply = scoreChangeUseCases({
      storeFor: () =>
        ({
          byId: async () => earlier,
          latest: async () => earlier,
          interviewChanges: async () => [],
          lock: async () => undefined,
          applied: async () => null,
          insert: async () => undefined,
          insertInterviewChanges: async () => undefined,
          insertOutcomes: async () => undefined,
        }) as unknown as AssessmentStore,
      authorize: async () => undefined,
      candidateJob: async () => null,
      evidenceForJob: async () => [],
      interviewOf: async () => ({
        candidateId: earlier.candidateId,
        jobId: earlier.jobId,
        competencyIds: [PYTHON],
        status: 'completed',
      }),
      auditScoreChange: async (_ctx: unknown, entry: (typeof audited)[number]) => void audited.push(entry),
      newId: () => id(9),
      now: () => new Date('2026-12-06T09:00:00.000Z'),
    } as unknown as ScoreChangePorts);
    const { previewId } = await apply.previewScoreChange(ctx, input);
    const row = await apply.applyScoreChange(ctx, {
      ...input,
      previewId,
      reason: 'Walked through it.',
      idempotencyKey: id(10),
    });
    expect(audited).toHaveLength(1);
    expect(audited[0]?.before).toMatchObject({ resultId: earlier.id, backedScore: earlier.backedScore });
    expect(audited[0]?.after.backedScore).toBe(row.backedScore);
  });
});
