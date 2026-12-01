import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { recordFeedback } from './recordFeedback.ts';

// AIV-P1-126: the feedback action. The assessment module is replaced; its rules, job scope, audit and row-level security
// are proven against PostgreSQL in tests/integration/src/ai-feedback.test.ts.
const RESULT = '0190d4a2-0000-7000-8000-0000000000b1';
const ctx = {};
const assessment = vi.hoisted(() => ({ recordAiFeedback: vi.fn() }));
const logged = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }));
vi.mock('@/server/assessment', () => ({ getAssessment: () => assessment }));
vi.mock('@credalent/observability', () => ({ log: logged }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: object) => unknown) => ({ value: await fn(ctx) }),
}));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  },
}));

const input = { subjectKind: 'explanation', subjectId: RESULT, verdict: 'corrected', reasonCode: 'unclear' } as const;

beforeEach(() => {
  vi.clearAllMocks();
  assessment.recordAiFeedback.mockResolvedValue({ feedbackId: 'f1' });
});

describe('the AI feedback action', () => {
  it('records the verdict and reason on the subject', async () => {
    expect(await recordFeedback(input)).toEqual({ ok: true });
    expect(assessment.recordAiFeedback).toHaveBeenCalledWith(ctx, input);
  });

  it('refuses free text or an unknown code before anything runs', async () => {
    expect(await recordFeedback({ ...input, comment: 'He did not build it' })).toEqual({ ok: false, error: 'invalid' });
    expect(await recordFeedback({ ...input, reasonCode: 'made_up' })).toEqual({ ok: false, error: 'invalid' });
    expect(assessment.recordAiFeedback).not.toHaveBeenCalled();
  });

  it("answers invalid when the module refuses the input (a reason missing with 'corrected')", async () => {
    assessment.recordAiFeedback.mockRejectedValueOnce(new ZodError([]));
    expect(await recordFeedback({ ...input, reasonCode: null })).toEqual({ ok: false, error: 'invalid' });
  });

  // SAFETY: mutation check: dropped `if (error instanceof ForbiddenError) forbidden()` -> this test failed ('failed')
  it('an interviewer, or a member off the job, gets the 403 page', async () => {
    assessment.recordAiFeedback.mockRejectedValueOnce(new ForbiddenError());
    await expect(recordFeedback(input)).rejects.toThrow('403');
  });

  // SAFETY: mutation check: logged the parsed input with the error -> this test failed
  it('logs a failure by its error type only: no verdict, reason or id (AGENTS.md 1.2)', async () => {
    await recordFeedback(input);
    assessment.recordAiFeedback.mockRejectedValueOnce(new Error('connection reset'));
    expect(await recordFeedback(input)).toEqual({ ok: false, error: 'failed' });
    const lines = JSON.stringify([...logged.info.mock.calls, ...logged.error.mock.calls, ...logged.warn.mock.calls]);
    expect(lines).toContain('Error');
    expect(lines).not.toMatch(/corrected|unclear|explanation|0190d4a2/);
  });
});
