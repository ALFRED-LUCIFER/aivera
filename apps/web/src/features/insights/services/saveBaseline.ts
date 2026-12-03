'use server';

import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, unstable_rethrow } from 'next/navigation';
import { getInsights } from '@/server/insights';
import { inActiveWorkspace } from '@/server/workspace';
import { baselineFormSchema, type SaveBaselineResult } from '../domain/value.ts';

/**
 * Saves the workspace's own baseline for interviews per completed hire (AIV-P2-025) through the insights contract,
 * which audits the change last. Admins and recruiters (`insights.baseline`); anyone else gets the 403 page. Logs the
 * error name only, never the source text.
 */
export async function saveBaseline(input: unknown): Promise<SaveBaselineResult> {
  const parsed = baselineFormSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  let result;
  try {
    result = await inActiveWorkspace((ctx) =>
      getInsights().setBaseline(ctx, { metric: 'interviews_per_completed_hire', ...parsed.data }),
    );
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    log.error(
      { area: 'insights', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'baseline save failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  revalidatePath('/app/value');
  return { ok: true };
}
