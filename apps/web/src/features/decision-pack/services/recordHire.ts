'use server';

import { PackError } from '@credalent/decisions';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getDecisions } from '@/server/decisions';
import { inActiveWorkspace } from '@/server/workspace';
import { recordHireSchema, type RecordHireResult } from '../domain/pack.ts';

/**
 * Records "Hired" for a member the hiring owner advanced on the decided pack (AIV-P2-032) through the decisions contract:
 * the hire, one `HireCompleted.v1` and its audit entry, last. Only the hiring owner named on the pack's job may: the
 * module refuses anyone else with `ForbiddenError`, so a direct request gets the 403 page. It contacts no candidate.
 * Logs ids and error names only, never the reason.
 */
export async function recordHire(input: unknown): Promise<RecordHireResult> {
  const parsed = recordHireSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  let result;
  try {
    result = await inActiveWorkspace((ctx) => getDecisions().recordHire(ctx, parsed.data));
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof PackError) {
      if (error.code === 'pack_not_found') notFound();
      return { ok: false, error: error.code === 'hire_recorded' ? 'recorded' : 'invalid' };
    }
    log.error(
      { area: 'decisions', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'record hire failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  log.info({ area: 'decisions', packId: parsed.data.packId }, 'hire recorded');
  revalidatePath('/app', 'layout');
  return { ok: true };
}
