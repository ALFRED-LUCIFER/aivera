'use server';

import { log } from '@credalent/observability';
import { unstable_rethrow } from 'next/navigation';
import { recordCandidateDeletionRequest } from '@/server/people';
import { publicEntry } from '@/server/publicEntry';
import type { DeleteRequestResult } from '../domain/deleteData.ts';
import { deleteDataAllowed } from './limit.ts';
import { verifyDeleteLink } from './verifyDeleteLink.ts';

/**
 * "Ask us to delete my data" (AIV-P2-090): records the candidate's deletion request once, in the link's workspace,
 * audited as the candidate. Nothing about the candidate or the token reaches a log (AGENTS.md 1.2).
 */
export const requestDataDeletion = publicEntry(
  "the signed link's token is the only credential: it records a request for its own candidate, in its own workspace",
  async (token: unknown): Promise<DeleteRequestResult> => {
    if (!(await deleteDataAllowed())) return 'limited';
    // SAFETY: mutation check: skip the signature check -> deleteData.test.ts "A changed link is refused" failed
    const ids = verifyDeleteLink(token);
    if (!ids) return 'invalid';
    try {
      return await recordCandidateDeletionRequest(ids.workspaceId, ids.candidateId);
    } catch (error) {
      unstable_rethrow(error);
      log.warn(
        { area: 'delete-data', 'error.type': error instanceof Error ? error.name : 'unknown' },
        'deletion request not recorded',
      );
      return 'failed';
    }
  },
);
