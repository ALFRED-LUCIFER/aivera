import { z } from 'zod';
import { REASON_MAX } from './hiringOwner.ts';

/** Closing or reopening a job (AIV-P1-206); the server action validates it with the same schema. */
export const closeJobSchema = z.object({
  jobId: z.uuid(),
  reopen: z.boolean(),
  reason: z.string().trim().min(1).max(REASON_MAX),
});

export type CloseJobResult = { ok: true } | { ok: false; error: 'invalid' | 'failed' };

/** What the close (or reopen) dialog shows and does; the controller hook builds it and the component renders it. */
export type CloseJobView = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reason: string;
  onReasonChange: (reason: string) => void;
  /** Shown once a confirm was tried with no reason. */
  reasonError: boolean;
  /** Resolves false (nothing tried) with no reason; rejects when the change was not saved. */
  onConfirm: () => Promise<boolean>;
};
