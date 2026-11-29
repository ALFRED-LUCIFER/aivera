'use server';

import { PackError } from '@credalent/decisions';
import { log } from '@credalent/observability';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getDecisions } from '@/server/decisions';
import { inActiveWorkspace } from '@/server/workspace';
import { memberFactsInputSchema, packNoteInputSchema, refusal, type SaveResult } from '../domain/pack.ts';

/**
 * Saves the recruiter's note for the hiring owner on a pack (AIV-P1-174). The decisions module authorises it
 * (`pack.prepare`: admins and recruiters on the job; anyone else gets the 403 page) and audits `pack.note.updated`, last.
 */
export async function setPackNote(input: unknown): Promise<SaveResult> {
  const parsed = packNoteInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed);
  const { packId, note } = parsed.data;
  return save('pack note', packId, (ctx) => getDecisions().setPackNote(ctx, packId, note));
}

/**
 * Saves what the recruiter knows about one member of a pack (AIV-P1-174), with `setPackNote`'s access. The audit entry
 * (`pack.member.facts.updated`) names the changed fields, never their values.
 */
export async function setMemberFacts(input: unknown): Promise<SaveResult> {
  const parsed = memberFactsInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed);
  const { packId, candidateId, facts } = parsed.data;
  return save('member facts', packId, (ctx) => getDecisions().setMemberFacts(ctx, packId, candidateId, facts));
}

// The field and the message key only: zod's issue never carries the refused value here (AGENTS.md 1.2).
const invalid = (parsed: Parameters<typeof refusal>[0]): SaveResult => ({
  ok: false,
  error: 'invalid',
  ...(refusal(parsed) ?? { field: '', message: '' }),
});

/** Runs `write` in the active workspace; logs the pack id and the error's name only, never a value. */
async function save(
  what: string,
  packId: string,
  write: (ctx: WorkspaceContext) => Promise<void>,
): Promise<SaveResult> {
  let result;
  try {
    result = await inActiveWorkspace(write);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof PackError && error.code === 'pack_not_found') notFound();
    log.error(
      { area: 'decisions', packId, 'error.type': error instanceof Error ? error.name : 'unknown' },
      `${what} not saved`,
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  log.info({ area: 'decisions', packId }, `${what} saved`);
  revalidatePath('/app', 'layout');
  return { ok: true };
}
