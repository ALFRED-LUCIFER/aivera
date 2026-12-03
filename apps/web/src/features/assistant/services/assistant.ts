'use server';

import { AssistantError, type Answer, type ContextLine } from '@credalent/assistant';
import { log } from '@credalent/observability';
import { unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import { getAssistant } from '@/server/assistant';
import { inActiveWorkspace } from '@/server/workspace';
import type { ConfirmOutcome } from '../domain/assistant.ts';

// The drawer's three calls (AIV-P2-028 to AIV-P2-030). The assistant module validates every input, authorises
// `assistant.ask` and checks each id against the member's workspace: a refusal renders the 403 page (inActiveWorkspace).
// The question and the answer are never logged: log lines carry error names only (AGENTS.md 1.2).

const failed = (what: string, error: unknown) => {
  unstable_rethrow(error);
  log.error({ area: 'assistant', 'error.type': error instanceof Error ? error.name : 'unknown' }, `${what} failed`);
};

/** The context line's parts for the page; null with no workspace or when it cannot be read (the drawer says "this page"). */
export async function describeAssistantContext(context: unknown): Promise<ContextLine | null> {
  try {
    return (await inActiveWorkspace((ctx) => getAssistant().describeContext(ctx, context)))?.value ?? null;
  } catch (error) {
    failed('assistant context', error);
    return null;
  }
}

/** Asks the assistant; anything unexpected reads as unavailable, and the page keeps working. */
export async function askAssistant(input: unknown): Promise<Answer> {
  try {
    return (await inActiveWorkspace((ctx) => getAssistant().ask(ctx, input)))?.value ?? { status: 'unavailable' };
  } catch (error) {
    failed('assistant ask', error);
    return { status: 'unavailable' };
  }
}

/** Confirms one proposal; it throws when the change did not go through, so the preview says nothing was changed. */
export async function confirmAssistantAction(proposalId: unknown): Promise<ConfirmOutcome> {
  const id = z.uuid().parse(proposalId);
  try {
    const result = await inActiveWorkspace((ctx) => getAssistant().confirmAction(ctx, id));
    if (!result) return { status: 'not_found' };
    log.info({ area: 'assistant', proposalId: id, status: result.value.status }, 'assistant proposal confirmed');
    return result.value;
  } catch (error) {
    if (error instanceof AssistantError) return { status: error.code === 'proposal_expired' ? 'expired' : 'not_found' };
    failed('assistant confirm', error);
    throw new Error('Not applied', { cause: error });
  }
}
