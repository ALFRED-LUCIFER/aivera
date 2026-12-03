import { z } from 'zod';

// AIV-P2-090: the candidate's invitation for the slot the recruiter picked, drafted as a preview after the schedule is
// saved, and sent only when they choose "Send invitation".

/** What "Send invitation" posts: the interview and the slot the preview showed, so a moved interview sends nothing. */
export const sendInvitationSchema = z.strictObject({ interviewId: z.uuid(), scheduledAt: z.iso.datetime() });
export type SendInvitationInput = z.infer<typeof sendInvitationSchema>;

export type InvitationError = 'pastTime' | 'noEmail' | 'changed' | 'failed';
/** `sent` also when this slot's invitation was already sent: a repeat or double click sends nothing more. */
export type SendInvitationResult = { ok: true } | { ok: false; error: InvitationError };

/** The draft the preview shows, from the row and the time and interviewer just saved. */
export type InvitationDraft = {
  interviewId: string;
  /** Null: the person has no name yet. */
  candidate: string | null;
  job: string;
  round: number;
  roundName: string | null;
  interviewer: string;
  /** ISO time of the slot. */
  scheduledAt: string;
  competencies: string[];
};
