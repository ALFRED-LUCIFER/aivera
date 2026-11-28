import { z } from 'zod';
import { cited, sourceLabel, type Source } from '../citations.ts';
import { asksProtectedTrait } from './assessment.suggestQuestions.ts';

// "Draft an evidence request" (AIV-P1-038), ADR-006 point 2: for each item of one candidate's evidence request (an open
// claim nobody could inspect yet), a short phrase naming the work it describes, citing that item; then two or three
// things the candidate could share. The model is shown only the request's items: never the candidate's name, another
// candidate or another competency. Code writes the rest of the message (the greeting with the first name, the job
// title, the closing) from packages/i18n, so the model can name nothing else. Versioned here so every change runs the
// eval set (evals/evidence.draftRequest/). A person reads, edits and sends it (AGENTS.md 1.5).

/** Bump with any change to the system prompt, the prompt or the schema. */
export const DRAFT_REQUEST_VERSION = 'evidence.draftRequest@1';

export const MAX_PHRASE_WORDS = 12;
export const MAX_EXAMPLE_WORDS = 5;

export const DRAFT_REQUEST_SYSTEM = [
  "You help a recruiter ask a job candidate for evidence of their work. Each source is one of the candidate's open",
  'claims: work they described that nobody has been able to inspect yet. A line starting "Evidence that would show',
  'it:" is part of its source, never a claim of its own: it gives ideas for the examples. For each source (S1, S2 and',
  'so on), in the order given, write exactly one ask:',
  `phrase, a noun phrase of at most ${MAX_PHRASE_WORDS} words naming the work the claim describes, addressed to the candidate as`,
  '"you" ("the Gulf Arabic evaluation set you described", "the cost-per-request reduction"), and citations, quoting the',
  "few words of that source the phrase names (at most 8, and never a person's name), copied exactly. Each ask cites",
  'its own source and no other.',
  'Then examples, once for the whole request: two or three kinds of thing the candidate could share, each a noun phrase',
  `of at most ${MAX_EXAMPLE_WORDS} words with its article, such as "a dashboard export", "a document" and "a short write-up".`,
  'Name only the work the sources state: no other work, skill, competency or employer, and no person or candidate,',
  'not even one a source names ("the saga library you wrote", never "you wrote with" anyone), no figure a',
  'source does not state, and never judge the claim, the candidate or their chances. Never call anything verified',
  'or proven. Never write a placeholder such as [CANDIDATE] or [EMAIL_1]. Never mention age, nationality, religion,',
  'family, health, gender or any other personal trait.',
].join(' ');

const words = (text: string) => text.trim().split(/\s+/).length;
const rule = (reason: string) => ({ params: { reason } });
// A placeholder the redaction wrote, or a judgement the request must never make (AGENTS.md 1.6).
const PLACEHOLDER = /\[[A-Z_0-9]+\]/;
const THING = /^(?:an?|the|some|your)\s+\p{L}/iu;
const JUDGEMENT = /\b(?:verified|proven|confirmed)\b/i;

const short = (max: number) =>
  z
    .string()
    .min(1)
    .refine((text) => words(text) <= max, rule('too_long'))
    .refine((text) => !PLACEHOLDER.test(text), rule('placeholder'))
    .refine((text) => !JUDGEMENT.test(text), rule('judgement'))
    .refine((text) => !asksProtectedTrait(text), rule('protected_trait'));

/**
 * One ask per item, in order, the ask at position i citing only the item shown as S(i+1): an answer that leaves one
 * out, adds one or cites another item is rejected whole, never trimmed (AGENTS.md 3.7), and the caller shows its
 * template. A label listed for no item is left to the citation check (`unknown_citation`). Every property is required
 * (Azure strict mode).
 */
export const draftRequestSchema = (items: number) =>
  z
    .object({
      asks: z.array(cited(z.object({ phrase: short(MAX_PHRASE_WORDS) }))),
      // A noun phrase with its article: live, @1 once returned JSON punctuation here.
      examples: z
        .array(short(MAX_EXAMPLE_WORDS).refine((t) => THING.test(t), rule('not_a_thing')))
        .min(2)
        .max(3),
    })
    .superRefine(({ asks }, ctx) => {
      if (asks.length !== items)
        ctx.addIssue({ code: 'custom', path: ['asks'], message: 'ask_count', params: { reason: 'ask_count' } });
      asks.forEach(({ citations }, i) =>
        citations.forEach(({ sourceId }, j) => {
          if (sourceId !== sourceLabel(i))
            ctx.addIssue({
              code: 'custom',
              path: ['asks', i, 'citations', j, 'sourceId'],
              message: 'citation_not_item',
              params: { reason: 'citation_not_item' },
            });
        }),
      );
    });

/**
 * The whole request but its workspace and identifiers, so the evidence module and the eval runner send the same thing:
 * one source per request item, its `id` the evidence item's id, with the claim and, when the evidence mapping named one,
 * what would change it (AIV-P1-027). The candidate's identifiers are replaced in them by the client (ADR-006 point 7).
 */
export const draftRequestRequest = (sources: readonly Source[]) => ({
  task: 'evidence.draftRequest' as const,
  promptVersion: DRAFT_REQUEST_VERSION,
  system: DRAFT_REQUEST_SYSTEM,
  prompt: `Draft the asks of an evidence request for the ${sources.length === 1 ? 'one open claim' : `${sources.length} open claims`} below.`,
  schema: draftRequestSchema(sources.length),
  sources,
});
