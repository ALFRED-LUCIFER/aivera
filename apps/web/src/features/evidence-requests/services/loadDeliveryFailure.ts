import type { DeliveryFailure } from '@credalent/evidence';
import { getEvidence } from '@/server/evidence';
import { inActiveWorkspace } from '@/server/workspace';
import { openInput } from '../domain/request.ts';

/**
 * How the candidate's sent request for the job was not delivered (AIV-P1-170), for the profile's "Not delivered"; null
 * when it was, when there is none, or with no workspace. Only for members who send requests: the evidence module
 * authorises the read (admins and recruiters) and refuses anyone else.
 */
export async function loadDeliveryFailure(candidateId: string, jobId: string): Promise<DeliveryFailure | null> {
  const parsed = openInput.safeParse({ candidateId, jobId });
  if (!parsed.success) return null;
  const result = await inActiveWorkspace((ctx) =>
    getEvidence().getOpenRequest(ctx, parsed.data.candidateId, parsed.data.jobId),
  );
  const request = result?.value;
  return request?.status === 'sent' ? (request.deliveryFailure ?? null) : null;
}
