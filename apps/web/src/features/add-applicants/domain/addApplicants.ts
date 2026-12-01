import { MAX_BATCH_ARRIVALS, type Source } from '@credalent/intake';
import { z } from 'zod';
import { checkUpload, uploadRequestFor, type DirectUpload } from '@/features/files/domain/files.ts';

// Adding applicants by hand (AIV-P1-019): one or more clean CVs and the channel they came through.

/** The sources in the order the dialog offers them, each with its label key under `addApplicants.sources`. */
export const SOURCE_OPTIONS = [
  'linkedin',
  'referral',
  'email',
  'whatsapp',
  'careers_page',
] as const satisfies readonly Source[];
export type UploadSource = (typeof SOURCE_OPTIONS)[number];

/**
 * The confirmation shown above the add button (AIV-P1-104), as a message key under `import.rightToProcess` with the job
 * title as a parameter. The batch stores this key and its version, so a changed wording is a new key (`.v2`), never an
 * edit of this one. The key is the app's, never the browser's.
 */
export const RIGHT_TO_PROCESS_KEY = 'import.rightToProcess.v1';

/** The server action's input, validated again on the server (AGENTS.md 3.7). Never the workspace: that is the session's. */
export const addApplicantsSchema = z.strictObject({
  jobId: z.uuid(),
  /** The recruiter's tick: responsible for the right to process these CVs for this job. */
  rightToProcessConfirmed: z.literal(true),
  source: z.enum(SOURCE_OPTIONS),
  // One upload per CV; the same file twice would only add an empty second source. Up to 200 per save (AIV-P1-101, the
  // Import artboard's batch size; intake refuses more too); the files module limits each file, not a batch.
  // shortcut: every CV is filed in turn in one transaction: 200 CVs (10 exact duplicates) took 2,019 queries and 1.2 s on
  // local PostgreSQL (AIV-P1-111, tests/integration/src/add-applicants.test.ts, 30 s budget); queue the batch through
  // the outbox if Azure dev's latency takes a 200-CV save near that budget.
  fileIds: z
    .array(z.uuid())
    .min(1)
    .max(MAX_BATCH_ARRIVALS)
    .refine((ids) => new Set(ids).size === ids.length),
});
export type AddApplicantsInput = z.infer<typeof addApplicantsSchema>;

/**
 * Per CV, whether it opened a new application or added a source to one this person already has for the job. `failed`
 * is the files message for a storage or server failure; `notAccepted` is the files module's own message for a CV that
 * is not clean.
 */
export type AddApplicantsResult =
  | { ok: true; applications: { applicationId: string; created: boolean }[] }
  | { ok: false; error: 'notAccepted' | 'jobNotFound' | 'confirmationRequired' | 'failed' };

/**
 * One file of the Add CVs dialog, listed by its name with its own result (AIV-P1-165): its upload, then whether the
 * save opened an application for it or added a source to one. The name stays in the browser, for this list only.
 */
export type CvRow = { key: string; name: string; upload: DirectUpload; added?: 'created' | 'sourceAdded' };

/**
 * The files of one pick that go on the list, in pick order: every file the limits refuse (listed with its reason) and
 * the files that fit while the next save, counting the rows already waiting for it, stays within 200. `over` is how
 * many were left out.
 */
export function withinSave(files: File[], rows: CvRow[]): { take: File[]; over: number } {
  let left = MAX_BATCH_ARRIVALS - rows.filter((r) => !r.added && r.upload.phase !== 'error').length;
  const take = files.filter((file) => checkUpload(uploadRequestFor('cv', file)) !== null || left-- > 0);
  return { take, over: files.length - take.length };
}
