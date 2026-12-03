'use server';

import { log } from '@credalent/observability';
import { getClientShares } from '@/server/decisions';
import { publicEntry } from '@/server/publicEntry';
import { windowLimiter } from '@/server/rateLimit';
import { clientDecisionsSchema, type ClientDecisionsResult } from '../domain/pack.ts';

// Each link gets its own budget: 10 sends a minute (AIV-P2-014). Keyed by the token in memory only; never logged.
const allow = windowLimiter(10, 60_000);

/**
 * "Send decisions to the recruiter" on the client's shortlist (AIV-P2-014). No session: the link's token is the only
 * credential, and it writes only its own share's choices, once. Nothing is sent to any candidate (AGENTS.md 1.5).
 * Next's server actions refuse a cross-site post (their Origin check), so no cookie is needed.
 */
export const sendClientDecisions = publicEntry(
  "the link's token is the only credential: it stores only its own share's choices, once, in its own workspace",
  async (input: unknown): Promise<ClientDecisionsResult> => {
    const parsed = clientDecisionsSchema.safeParse(input);
    if (!parsed.success) return { status: 'failed' };
    const { token, responses } = parsed.data;
    if (!allow(token, Date.now())) return { status: 'limited' };
    try {
      const outcome = await getClientShares().respond(token, responses);
      if (outcome.status === 'sent' || outcome.status === 'incomplete' || outcome.status === 'already_sent')
        return outcome;
      return { status: outcome.status === 'invalid' ? 'failed' : 'gone' };
    } catch (error) {
      log.error(
        { area: 'decisions', 'error.type': error instanceof Error ? error.name : 'unknown' },
        'client decisions failed',
      );
      return { status: 'failed' };
    }
  },
);
