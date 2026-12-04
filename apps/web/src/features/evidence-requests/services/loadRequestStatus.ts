import type { DeliveryFailure } from '@credalent/evidence';
import { getEvidence } from '@/server/evidence';
import { inActiveWorkspace } from '@/server/workspace';
import { openInput } from '../domain/request.ts';

/**
 * What the profile says about the candidate's request for the job: how its email was not delivered (AIV-P1-170), and
 * the GitHub login the candidate confirmed on the upload page (AIV-P1-187), her own claim. Each null when there is
 * none, with no workspace or no request. Only for members who send requests: the evidence module authorises the read
 * (admins and recruiters) and refuses anyone else.
 */
export async function loadRequestStatus(
  candidateId: string,
  jobId: string,
): Promise<{ notDelivered: DeliveryFailure | null; confirmedLogin: string | null }> {
  const none = { notDelivered: null, confirmedLogin: null };
  const parsed = openInput.safeParse({ candidateId, jobId });
  if (!parsed.success) return none;
  const result = await inActiveWorkspace((ctx) =>
    getEvidence().getOpenRequest(ctx, parsed.data.candidateId, parsed.data.jobId),
  );
  const request = result?.value;
  if (!request) return none;
  return {
    notDelivered: request.status === 'sent' ? (request.deliveryFailure ?? null) : null,
    confirmedLogin: request.confirmedLogin ?? null,
  };
}
