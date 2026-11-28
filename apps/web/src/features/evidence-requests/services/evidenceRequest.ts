'use server';

import { EvidenceError } from '@credalent/evidence';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getEvidence } from '@/server/evidence';
import { inActiveWorkspace } from '@/server/workspace';
import { openInput, saveInput, type OpenOutcome, type SaveOutcome } from '../domain/request.ts';

const failed = (area: string, error: unknown) =>
  // The name only: an error's detail could repeat a claim or the message (AGENTS.md 1.2).
  log.warn({ area: 'evidence-requests', 'error.type': error instanceof Error ? error.name : 'unknown' }, area);

/**
 * "Request evidence" (AIV-P1-038): the candidate's open request for the job, or a new draft naming only their open
 * claims, with its message drafted by the model (or the template). The evidence module authorises it (admins and
 * recruiters; anyone else gets the 403 page) and audits a new draft. Nothing is sent or queued: sending is a person's
 * confirm (AIV-P1-039).
 */
// The draft commits (with its audit entry last) before the model is asked, in a transaction of its own, so a slow model
// never holds the new row's unique-index entry or delays the audit write.
// shortcut: the model call (up to 30 s, twice on a rejected answer) still holds a connection for its transaction, as
// the suggested questions' does; move it to a worker if pilot recruiters wait on it or it starves the pool.
export async function openEvidenceRequest(input: unknown): Promise<OpenOutcome> {
  const parsed = openInput.safeParse(input);
  if (!parsed.success) notFound();
  const { candidateId, jobId } = parsed.data;
  try {
    const evidence = getEvidence();
    const opened = await inActiveWorkspace(
      async (ctx) =>
        (await evidence.getOpenRequest(ctx, candidateId, jobId)) ??
        (await evidence.createDraftRequest(ctx, { candidateId, jobId })),
    );
    if (!opened) forbidden();
    if (opened.value.status !== 'draft') return { status: 'alreadySent' };
    const requestId = opened.value.id;
    const result = await inActiveWorkspace(async (ctx): Promise<OpenOutcome> => {
      const { request, drafted } = await evidence.draftRequestMessage(ctx, requestId);
      const claims = request.items.map((item) => item.claim);
      return { status: 'ready', draft: { requestId: request.id, saved: request.message, claims, drafted } };
    });
    if (!result) forbidden();
    return result.value;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof EvidenceError && error.code === 'nothing_to_request') return { status: 'nothing' };
    failed('evidence request draft failed', error);
    return { status: 'failed' };
  }
}

/** A person's edit of the draft's message, saved on the draft and audited by the evidence module; nothing is sent. */
export async function saveEvidenceRequestMessage(input: unknown): Promise<SaveOutcome> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false };
  try {
    const result = await inActiveWorkspace((ctx) =>
      getEvidence().saveRequestMessage(ctx, parsed.data.requestId, parsed.data.message),
    );
    if (!result) forbidden();
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    failed('evidence request edit failed', error);
    return { ok: false };
  }
}
