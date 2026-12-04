'use server';

import { EvidenceError } from '@credalent/evidence';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getEvidence } from '@/server/evidence';
import { inActiveWorkspace } from '@/server/workspace';
import { resolveDuplicateSchema, type ResolveDuplicateResult } from '../domain/duplicates.ts';

/**
 * Resolves an "Also submitted by another applicant" flag with a reason (AIV-P1-133), in the active workspace. The
 * evidence module authorises it (admins and recruiters) and audits it last (`evidence.flag_resolved`: member, time,
 * reason); it changes no score, rank, stage or contact. A hiring owner or interviewer gets the 403 page; another
 * workspace's flag is not found. Logs the flag id and error names only, never a name, label or excerpt (AGENTS.md 1.2).
 */
export async function resolveDuplicate(input: unknown): Promise<ResolveDuplicateResult> {
  const parsed = resolveDuplicateSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  const { flagId, resolution } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace((ctx) => getEvidence().resolveDuplicateFlag(ctx, flagId, resolution));
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof EvidenceError && error.code === 'flag_not_found') notFound();
    log.error(
      { area: 'evidence', flagId, 'error.type': error instanceof Error ? error.name : 'unknown' },
      'duplicate flag resolve failed',
    );
    return { ok: false };
  }
  if (!result) forbidden();
  log.info({ area: 'evidence', flagId }, 'duplicate flag resolved');
  // Both applicants' profiles show the resolution.
  revalidatePath('/app/candidates/[candidateId]', 'page');
  return { ok: true };
}
