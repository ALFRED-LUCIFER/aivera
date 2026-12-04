import { z } from 'zod';

// The page the recruiter asks from (AIV-P2-028): which screen, and the opaque ids it shows. The drawer sends it; the
// module checks every id against the member's workspace before anything is read or sent to the model.

/** Every recruiter screen the drawer opens on (docs/01-design/screens.md). */
export const PAGES = [
  'desk',
  'inbox',
  'jobs',
  'job_new',
  'job',
  'candidates',
  'rubric',
  'evidence',
  'import',
  'calibrate',
  'compare',
  'candidate',
  'people',
  'pool',
  'interviews',
  'interview',
  'packs',
  'pack',
  'value',
  'settings',
] as const;
export type Page = (typeof PAGES)[number];

export const pageContextSchema = z.strictObject({
  page: z.enum(PAGES),
  jobId: z.uuid().optional(),
  candidateId: z.uuid().optional(),
  packId: z.uuid().optional(),
  interviewId: z.uuid().optional(),
});
export type PageContext = z.infer<typeof pageContextSchema>;

/** The longest question the drawer sends; a longer one is refused before anything is read. */
export const QUESTION_MAX = 500;

export const askInputSchema = z.strictObject({
  context: pageContextSchema,
  question: z.string().trim().min(1).max(QUESTION_MAX),
});
export type AskInput = z.input<typeof askInputSchema>;

/** What the drawer's "Context: …" line is built from; each part is null where the page has none. */
export type ContextLine = {
  page: Page;
  /** The job's title, the pack's name, or the person's name on a candidate or interview page. */
  title: string | null;
  /** The job's title beside a person's name ("Sara Al Qahtani, Senior AI Engineer"). */
  subtitle: string | null;
  /** Jobs, candidates, people or interviews counted on the page; null where the page counts nothing. */
  count: number | null;
  /** The interview's round, or the rubric's version. */
  number: number | null;
};
