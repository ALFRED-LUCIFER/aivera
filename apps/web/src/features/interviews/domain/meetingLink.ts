import { MEETING_URL_MAX } from '@credalent/interviews';
import { z } from 'zod';
import type { InterviewRow } from './interviews.ts';

// AIV-P1-197: the interview's meeting link, set from the Interviews list. The interviews module's meetingUrlSchema
// decides what is accepted; the browser checks the same rule before posting.

/** What the dialog posts: a link, or null to remove it. One character past the bound so the module refuses it. */
export const meetingLinkInput = z.strictObject({
  interviewId: z.uuid(),
  url: z
    .string()
    .max(MEETING_URL_MAX + 1)
    .nullable(),
});

export type MeetingLinkError = 'refused' | 'ended' | 'changed' | 'failed';
export type MeetingLinkResult = { ok: true } | { ok: false; error: MeetingLinkError };

/** The meeting-link dialog: the controller hook builds it and the list only renders it. */
export type MeetingLinkView = {
  /** The interview the dialog is open for; null while closed. */
  row: InterviewRow | null;
  onOpen: (row: InterviewRow) => void;
  onClose: () => void;
  url: string;
  onUrlChange: (url: string) => void;
  error: MeetingLinkError | null;
  pending: boolean;
  onSave: () => void;
  /** Removes a saved link. */
  onRemove: () => void;
  /** Saved or removed since the page loaded: the banner says which. */
  done: 'saved' | 'removed' | null;
};
