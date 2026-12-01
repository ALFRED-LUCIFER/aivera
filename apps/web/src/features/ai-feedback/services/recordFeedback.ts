'use server';

import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { forbidden, unstable_rethrow } from 'next/navigation';
import { ZodError } from 'zod';
import { getAssessment } from '@/server/assessment';
import { inActiveWorkspace } from '@/server/workspace';
import { feedbackSchema, type FeedbackResult } from '../domain/feedback.ts';

// AIV-P1-126: "Helpful", "Not helpful" or "Correct…" on an AI output, in the active workspace. The assessment module
// checks the subject is the workspace's and that the member may (admins, recruiters, hiring owners on a granted job),
// stores the verdict and audits it last. Only a failure's error type is logged: never the verdict, the reason or an id
// beside them (AGENTS.md 1.2). The codes travel in the action's body, never a URL. Nothing on the page changes, so no
// path is revalidated.
export async function recordFeedback(input: unknown): Promise<FeedbackResult> {
  const parsed = feedbackSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  let result;
  try {
    result = await inActiveWorkspace((ctx) => getAssessment().recordAiFeedback(ctx, parsed.data));
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    // A reason missing with "not helpful" or "corrected", or a subject id of the wrong shape: the module's 400.
    if (error instanceof ZodError) return { ok: false, error: 'invalid' };
    log.error(
      { area: 'assessment', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'ai feedback failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  return { ok: true };
}
