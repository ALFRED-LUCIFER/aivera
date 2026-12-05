import type { FollowUpPolicy } from '@credalent/evidence';
import type { getTranslations } from '@credalent/i18n';
import { z } from 'zod';

// request_evidence (AIV-P1-235): the request as the candidate will get it. The output names no email address and no
// portal link: the link is the candidate's credential and never enters the chat (ADR-021 point 1).

type T = Awaited<ReturnType<typeof getTranslations>>;

export const requestEvidenceInput = z.strictObject({ candidateId: z.uuid(), jobId: z.uuid() });
export const requestEvidenceOutput = z.object({
  candidate: z.string(),
  items: z.array(z.string()),
  message: z.string(),
  followUp: z.string(),
  confirmationId: z.uuid().optional(),
  link: z.url(),
  summary: z.string(),
});

/** The request as the preview and the send describe it. */
export type ShownRequest = {
  candidate: string;
  title: string;
  /** The open claims, as recorded, in the request's order. */
  claims: readonly string[];
  listedProfile: boolean;
  confirmLogin: boolean;
  message: string;
  policy: FollowUpPolicy;
  /** The candidate's profile on the job, where the request is in Credalent. */
  link: string;
};

/** The preview (`sent` false): the items, the message, the follow-up and where it goes; or the request sent. */
export function requestEvidenceResult(
  t: T,
  shown: ShownRequest,
  sent = false,
): z.input<typeof requestEvidenceOutput> & { summary: string } {
  const items = [
    ...shown.claims,
    ...(shown.listedProfile ? [t('mcp.evidenceRequest.listedProfile')] : []),
    ...(shown.confirmLogin ? [t('mcp.evidenceRequest.login')] : []),
  ];
  const followUp = t('evidenceRequests.followUp', { days: shown.policy.afterDays, max: shown.policy.maxCount });
  const result = { candidate: shown.candidate, items, message: shown.message, followUp, link: shown.link };
  if (sent) return { ...result, summary: t('mcp.evidenceRequest.sent', { candidate: shown.candidate }) };
  return {
    ...result,
    summary: [
      t('mcp.evidenceRequest.preview', { candidate: shown.candidate, title: shown.title }),
      ...items.map((text, i) => t('mcp.evidenceRequest.item', { n: i + 1, text })),
      t('mcp.evidenceRequest.message', { message: shown.message }),
      followUp,
      t('mcp.evidenceRequest.to'),
    ].join('\n'),
  };
}
