'use server';

import { IntakeError } from '@credalent/intake';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, unstable_rethrow } from 'next/navigation';
import { getIntake } from '@/server/intake';
import { inActiveWorkspace } from '@/server/workspace';
import { moveSchema, type MoveResult } from '../domain/bulk.ts';

/**
 * Runs a confirmed Inbox bulk action in the active workspace (AIV-P1-023). Intake authorises every job (admins and
 * recruiters) and audits each move with the member and time; anyone else gets the 403 page. Nobody is contacted.
 * Logs counts and error names only.
 */
export async function moveFromInbox(input: unknown): Promise<MoveResult> {
  const parsed = moveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  let result;
  try {
    result = await inActiveWorkspace((ctx) => getIntake().moveFromInbox(ctx, parsed.data));
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof IntakeError) return { ok: false, error: 'refused' };
    log.error({ area: 'inbox', 'error.type': error instanceof Error ? error.name : 'unknown' }, 'inbox move failed');
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  log.info(
    {
      area: 'inbox',
      'credalent.intake.moved': result.value.moved.length,
      'credalent.intake.skipped': result.value.skipped.length,
    },
    'moved from inbox',
  );
  // The Inbox, its sidebar count and the job's stages all read the new stage.
  revalidatePath('/app', 'layout');
  return { ok: true, skipped: result.value.skipped };
}
