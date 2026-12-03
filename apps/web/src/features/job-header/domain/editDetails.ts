import { DEADLINE_KINDS, type DeadlineKind, type NextDeadline } from '@credalent/jobs';
import { z } from 'zod';
import { jobDetailsFields } from '@/features/job-new/domain/jobNew.ts';

/**
 * Editing a job's title, description and location (AIV-P1-207): the add-a-job rules; the server action uses it too.
 * With its next deadline (AIV-P2-018): a day (`YYYY-MM-DD`, '' for none) and what is due on it.
 */
export const editDetailsSchema = z.object({
  jobId: z.uuid(),
  ...jobDetailsFields,
  deadlineOn: z.union([z.literal(''), z.iso.date()]).optional(),
  deadlineKind: z.enum(DEADLINE_KINDS).optional(),
});

/** The fields as the form holds them; an empty location or deadline day is ''. */
export type DetailsValues = {
  title: string;
  description: string;
  location: string;
  deadlineOn: string;
  deadlineKind: DeadlineKind;
};

/** The deadline the form sent: left out keeps the job's, '' clears it. */
export const deadlineOf = ({
  deadlineOn,
  deadlineKind,
}: Pick<z.infer<typeof editDetailsSchema>, 'deadlineOn' | 'deadlineKind'>): NextDeadline | null | undefined =>
  deadlineOn === undefined
    ? undefined
    : deadlineOn === ''
      ? null
      : { on: deadlineOn, kind: deadlineKind ?? 'shortlist' };

export type EditDetailsResult = { ok: true } | { ok: false; error: 'invalid' | 'failed' };

/** What the edit dialog shows and does; the controller hook builds it and the component renders it. */
export type EditDetailsView = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  values: DetailsValues;
  onChange: (field: keyof DetailsValues, value: string) => void;
  /** Shown once a save was tried with no title. */
  titleError: boolean;
  pending: boolean;
  /** Why the last save failed: refused (`saveForbidden`, the 403 page's digest) or anything else. */
  failed: 'saveForbidden' | 'failed' | null;
  onSave: () => Promise<void>;
};
