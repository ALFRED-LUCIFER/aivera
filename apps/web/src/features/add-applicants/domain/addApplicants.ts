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

// One upload per CV; the same file twice would only add an empty second source. Up to 200 per save (AIV-P1-101, the
// Import artboard's batch size; intake refuses more too); the files module limits each file, not a batch.
const fileIds = z
  .array(z.uuid())
  .min(1)
  .max(MAX_BATCH_ARRIVALS)
  .refine((ids) => new Set(ids).size === ids.length);

/** The server action's input, validated again on the server (AGENTS.md 3.7). Never the workspace: that is the session's. */
export const addApplicantsSchema = z.strictObject({
  jobId: z.uuid(),
  /** The recruiter's tick: responsible for the right to process these CVs for this job. */
  rightToProcessConfirmed: z.literal(true),
  source: z.enum(SOURCE_OPTIONS),
  // shortcut: every CV is filed in turn in one transaction: 200 CVs (10 exact duplicates) took 2,019 queries and 1.2 s on
  // local PostgreSQL (AIV-P1-111, tests/integration/src/add-applicants.test.ts, 30 s budget); queue the batch through
  // the outbox if Azure dev's latency takes a 200-CV save near that budget.
  fileIds,
  /** The save's idempotency key (AIV-P1-102): confirming the same save twice adds once. */
  batchId: z.uuid(),
});
export type AddApplicantsInput = z.infer<typeof addApplicantsSchema>;

/**
 * Adding through a CV upload link (AIV-P1-231): the link's token instead of the job, which is the link's stored job,
 * never one from the request. The token is opaque; its shape is checked by intake's lookup, not here.
 */
export const addApplicantsByLinkSchema = addApplicantsSchema
  .omit({ jobId: true })
  .extend({ token: z.string().min(1).max(200) });
export type AddApplicantsByLinkInput = z.infer<typeof addApplicantsByLinkSchema>;

/** The check before adding (AIV-P1-102): the same job and clean CVs, read but not added. */
export const checkCvsSchema = z.strictObject({ jobId: z.uuid(), fileIds });
export type CheckCvsInput = z.infer<typeof checkCvsSchema>;

/**
 * What the check says about one CV: `key` is the person it belongs to (their id, or the CV's hash for someone new), so
 * two CVs with one key are one person; `name` is their name on the record, null when new or still unnamed.
 */
export type CvCheck = {
  fileId: string;
  key: string;
  /** The CV is already on a person's record: adding merges into it. */
  known: boolean;
  name: string | null;
  onJob: boolean;
  alsoIn: string[];
  submitted: { client: string; at: Date } | null;
};

export type CheckCvsResult =
  { ok: true; checks: CvCheck[] } | { ok: false; error: 'notAccepted' | 'jobNotFound' | 'failed' };

/**
 * Per CV, whether it opened a new application or added a source to one this person already has for the job. `failed`
 * is the files message for a storage or server failure; `notAccepted` is the files module's own message for a CV that
 * is not clean.
 */
export type AddApplicantsResult =
  | { ok: true; applications: { applicationId: string; created: boolean }[] }
  | {
      ok: false;
      // linkExpired: a CV upload link expired, used or not this member's (AIV-P1-231).
      error: 'notAccepted' | 'jobNotFound' | 'confirmationRequired' | 'alreadyAdded' | 'linkExpired' | 'failed';
    };

/**
 * One file of the Add CVs dialog, listed by its name with its own result (AIV-P1-165): its upload, then whether the
 * save opened an application for it or added a source to one. The name stays in the browser, for this list only.
 */
export type CvRow = {
  key: string;
  name: string;
  upload: DirectUpload;
  added?: 'created' | 'sourceAdded';
  /** The check before adding, once its CV is clean (AIV-P1-102). */
  check?: CvCheck;
};

/**
 * The check before adding over the rows not yet added (AIV-P1-102): how many files are read, how many people they are,
 * how many CVs merge into a person listed above them, and how many of those people this job's client has seen.
 * `repeats` are the row keys of those merged CVs, each shown "Duplicate merged".
 */
export function summariseCheck(rows: readonly CvRow[]) {
  const people = new Map<string, CvCheck>();
  const repeats = new Set<string>();
  let files = 0;
  for (const row of rows) {
    if (row.added || !row.check) continue;
    files++;
    if (people.has(row.check.key)) repeats.add(row.key);
    else people.set(row.check.key, row.check);
  }
  const submitted = [...people.values()].filter((c) => c.submitted).length;
  return { files, people: people.size, merged: repeats.size, submitted, repeats };
}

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
