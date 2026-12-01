import { z } from 'zod';
import { jobDetailsFields } from '@/features/job-new/domain/jobNew.ts';

/** Editing a job's title, description and location (AIV-P1-207): the add-a-job rules; the server action uses it too. */
export const editDetailsSchema = z.object({ jobId: z.uuid(), ...jobDetailsFields });

/** The three fields as the form holds them; an empty location is ''. */
export type DetailsValues = { title: string; description: string; location: string };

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
