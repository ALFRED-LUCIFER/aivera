'use server';

import { log } from '@credalent/observability';
import { packHref } from '@/features/ranking/domain/pack.ts';
import { getIdentity } from '@/server/auth';
import { getClientShares } from '@/server/decisions';
import { getNotifications } from '@/server/notifications';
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
      const email = getNotifications();
      // AIV-P2-015: the recruiter who shared the link hears once, with the send, by email (where sending is on) from the
      // client, so replies reach the client; My desk shows it either way. Never the choices or a candidate's evidence.
      const outcome = await getClientShares().respond(
        token,
        responses,
        email
          ? async (tx, share) => {
              const recruiter = await getIdentity().getUser(share.sharedBy);
              const workspace = typeof share.view['workspace'] === 'string' ? share.view['workspace'] : '';
              const jobTitle = typeof share.view['job'] === 'string' ? share.view['job'] : '';
              if (!recruiter || !workspace || !jobTitle) return;
              const { clientName: client, clientEmail } = share;
              await email.notifications.queueEmail(
                { tx, workspaceId: share.workspaceId },
                {
                  template: 'client-responded',
                  to: recruiter.email,
                  causedBy: share.id,
                  sender: { name: client, shortName: client, email: clientEmail, workspace },
                  data: { jobTitle, client, link: `${email.origin}${packHref(share.jobId, share.packId)}` },
                },
              );
            }
          : undefined,
      );
      if (outcome.status === 'sent' || outcome.status === 'incomplete' || outcome.status === 'already_sent')
        return outcome;
      if (outcome.status === 'decided') return { status: 'decided' };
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
