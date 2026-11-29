import { InterviewError } from '@credalent/interviews';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fillScorecard } from './summaryActions.ts';

// AIV-P1-115, AIV-P2-097: the fill action with the workspace context and the interviews module faked; the use case is tested in
// modules/interviews and against PostgreSQL in tests/integration. Synthetic ids only.
const ctx = { userId: 'u1', workspaceId: '0190d4a2-0000-7000-8000-000000000001', role: 'recruiter', tx: {} };
const INTERVIEW = '0190d4a2-0000-7000-9000-000000000060';
const SUMMARY = '0190d4a2-0000-7000-9000-000000000070';
const RETRIEVAL = '0190d4a2-0000-7000-9000-000000000040';
const fake = vi.hoisted(() => ({ fill: vi.fn(), panel: vi.fn() }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
}));
vi.mock('@/server/interviews', () => ({ getInterviews: () => ({ fillScorecardFromSummary: fake.fill }) }));
vi.mock('./loadSummary.ts', () => ({ panelOf: fake.panel }));
vi.mock('@credalent/observability', () => ({ log: { warn: vi.fn() } }));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  notFound: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  },
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  },
}));

const filled = { interviewId: INTERVIEW, summary: { summaryId: SUMMARY, status: 'filled' } };
const input = { interviewId: INTERVIEW, summaryId: SUMMARY, competencyIds: [RETRIEVAL] };
const draft = { competencies: [], recommendation: null };

beforeEach(() => {
  vi.resetAllMocks();
  fake.panel.mockResolvedValue(filled);
});

describe('fillScorecard', () => {
  it('answers the stored draft with the panel', async () => {
    fake.fill.mockResolvedValue(draft);
    await expect(fillScorecard(input)).resolves.toEqual({ panel: filled, draft });
    expect(fake.fill).toHaveBeenCalledWith(ctx, SUMMARY, [RETRIEVAL]);
  });

  it('a summary already decided (a fill in another tab) shows the stored panel and no draft, not "That did not go through"', async () => {
    fake.fill.mockRejectedValue(new InterviewError('summary_decided'));
    await expect(fillScorecard(input)).resolves.toEqual({ panel: filled, draft: null });
  });

  it('any other refusal still says so', async () => {
    fake.fill.mockRejectedValue(new InterviewError('scorecard_submitted'));
    await expect(fillScorecard(input)).resolves.toEqual({ error: 'scorecard_submitted' });
  });
});
