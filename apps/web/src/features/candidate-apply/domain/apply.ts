import { NAME_MAX } from '@credalent/candidates';
import { SLUG } from '@credalent/jobs';
import { z } from 'zod';
import type { DirectUpload } from '@/features/files/domain/files.ts';

// The candidate site's apply form (AIV-P3-008). Pure: no React, no I/O (ADR-003).

/** The consent text's version, stored with the consent (`candidate-accounts`); bump it when `apply.consent` changes. */
export const CONSENT_TEXT_VERSION = 'apply-to-job-v1';

/** Messages are keys under `apply.errors` in packages/i18n. */
export type ApplyErrorKey = 'fullNameRequired' | 'emailInvalid' | 'linkInvalid' | 'consentRequired';
type ApplyField = 'fullName' | 'email' | 'workLinks' | 'consent';

const LINK_MAX = 2048;
/** "Where you are based": a city and country, nothing longer. */
export const LOCATION_MAX = 120;

const isWebAddress = (value: string) => {
  const url = URL.parse(value);
  return url !== null && (url.protocol === 'https:' || url.protocol === 'http:');
};
// A blank field is no link; anything else must be an http(s) address.
const link = z
  .string()
  .trim()
  .max(LINK_MAX, 'linkInvalid')
  .refine((value) => value === '' || isWebAddress(value), 'linkInvalid');

/**
 * What the form sends, validated in the browser for the messages and again on the server (AGENTS.md 3.7). The job is
 * named by its public slug, never an id; the workspace and job come from the slug on the server. `applyKey` is the
 * form's random upload key.
 */
export const applyInput = z.strictObject({
  slug: z.string().max(100).regex(SLUG),
  applyKey: z.uuid(),
  fullName: z.string().trim().min(1, 'fullNameRequired').max(NAME_MAX, 'fullNameRequired'),
  email: z.email('emailInvalid').max(254, 'emailInvalid'),
  location: z.string().trim().max(LOCATION_MAX),
  cvFileId: z.uuid().nullable(),
  workLinks: z.array(link).max(2),
  consent: z.literal(true, 'consentRequired'),
});
export type ApplyInput = z.infer<typeof applyInput>;

/** The links the candidate filled in. */
export const filledLinks = (links: readonly string[]): string[] => links.filter((l) => l !== '');

/** The first message of each field the input failed on, or null when it passes. */
export function applyErrors(input: unknown): Partial<Record<ApplyField, ApplyErrorKey>> | null {
  const parsed = applyInput.safeParse(input);
  if (parsed.success) return null;
  const found: Partial<Record<ApplyField, ApplyErrorKey>> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (field === 'fullName' || field === 'email' || field === 'workLinks' || field === 'consent')
      found[field] ??= issue.message as ApplyErrorKey;
  }
  return found;
}

/** What `sendApplication` answers. `alreadyApplied` and `cvNotAccepted` have their own words; the rest are one retry. */
export type SendResult =
  { ok: true } | { ok: false; error: 'invalid' | 'alreadyApplied' | 'cvNotAccepted' | 'gone' | 'limited' | 'failed' };

/** A signed-in candidate's fields, prefilled; a guest's are empty. */
export type ApplyPrefill = { fullName: string; email: string; location: string };

export type ApplyPhase = 'editing' | 'sending' | 'sent';

/** What the form shows and does: the controller hook returns it, the component only renders it. */
export type ApplyModel = {
  phase: ApplyPhase;
  values: { fullName: string; email: string; location: string; workLinks: [string, string]; consent: boolean };
  /** Each field's message after a refused send; empty before the first send. */
  errors: Partial<Record<ApplyField, ApplyErrorKey>>;
  /** The server's refusal of the last send, or null. */
  failure: Exclude<Extract<SendResult, { ok: false }>['error'], 'cvNotAccepted'> | null;
  upload: DirectUpload;
  /** The picker's `accept`. */
  accept: string;
  onChange: (field: 'fullName' | 'email' | 'location', value: string) => void;
  onLink: (index: 0 | 1, value: string) => void;
  onConsent: (checked: boolean) => void;
  onFile: (file: File) => void;
  onSend: () => void;
  /** Whether the application went with no work link, for the evidence-later line. */
  sentWithoutLinks: boolean;
};

/** A filled link that is not a web address. */
export const badLink = (value: string): boolean => value.trim() !== '' && !isWebAddress(value.trim());

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** "six" for 6, as the copy reads; the numeral past ten. */
export const countWord = (n: number): string => WORDS[n] ?? String(n);
