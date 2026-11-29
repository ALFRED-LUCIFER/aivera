// What the recruiter knows about a pack and its members and Credalent has not checked (AIV-P1-174): a note for the
// hiring owner, and per member a notice period, salary expectation, location, languages and interview availability.
// Candidate personal data (AGENTS.md 1.2): each message is an i18n key naming the field, never the value.
import { z } from 'zod';
import { NOTE_MAX } from './pack.ts';

export const NOTICE_MAX_DAYS = 180;
export const LOCATION_MAX = 80;
export const LANGUAGES_MAX = 6;
export const LANGUAGE_MAX = 40;
export const AVAILABILITY_MAX = 120;
export const SALARY_CURRENCIES = ['AED', 'SAR'] as const;

/** Trimmed free text up to `max`; empty is not given (null). */
const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .nullable()
    .transform((s) => s || null);

/** The note for the whole pack: 1 to NOTE_MAX characters once trimmed, or cleared (null). */
export const packNoteSchema = optionalText(NOTE_MAX, 'decisionPack.note.max');

const minor = z
  .number({ error: 'decisionPack.facts.salary.range' })
  .int('decisionPack.facts.salary.range')
  .positive('decisionPack.facts.salary.range')
  // The columns are int4: a larger amount would fail in the database as a generic error, not this field's message.
  .max(2_147_483_647, 'decisionPack.facts.salary.range');

/** A monthly range in integer minor units (AGENTS.md 3.8): `0 < minMinor <= maxMinor`. */
export const salarySchema = z
  .strictObject({
    minMinor: minor,
    maxMinor: minor,
    currency: z.enum(SALARY_CURRENCIES, { error: 'decisionPack.facts.salary.currency' }),
  })
  .refine((s) => s.minMinor <= s.maxMinor, { message: 'decisionPack.facts.salary.range', path: ['maxMinor'] });

/** Every field may be not given: null, or no languages. */
export const memberFactsSchema = z.strictObject({
  /** Whole days; 0 reads "Available now". */
  notice: z
    .number({ error: 'decisionPack.facts.notice.range' })
    .int('decisionPack.facts.notice.range')
    .min(0, 'decisionPack.facts.notice.range')
    .max(NOTICE_MAX_DAYS, 'decisionPack.facts.notice.range')
    .nullable(),
  salary: salarySchema.nullable(),
  location: optionalText(LOCATION_MAX, 'decisionPack.facts.location.max'),
  languages: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'decisionPack.facts.languages.length')
        .max(LANGUAGE_MAX, 'decisionPack.facts.languages.length')
        // No control character, as the database's check reads them.
        .regex(/^\P{Cc}*$/u, 'decisionPack.facts.languages.length'),
    )
    .max(LANGUAGES_MAX, 'decisionPack.facts.languages.max'),
  availability: optionalText(AVAILABILITY_MAX, 'decisionPack.facts.availability.max'),
});
export type MemberFactsInput = z.input<typeof memberFactsSchema>;
export type MemberFacts = z.output<typeof memberFactsSchema>;
export type FactField = keyof MemberFacts;

export const NO_FACTS: MemberFacts = { notice: null, salary: null, location: null, languages: [], availability: null };

/** The fields whose value differs between `before` and `after`, in form order: what the audit entry names. */
export const changedFields = (before: MemberFacts, after: MemberFacts): FactField[] =>
  (Object.keys(NO_FACTS) as FactField[]).filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]));
