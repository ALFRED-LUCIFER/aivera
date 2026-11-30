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
// @3 (AIV-P1-173): an example counts its article in its word limit and names a kind of thing, not its contents. Live,
// @2 wrote "a before and after accuracy summary" (6 words, `too_long`) for a claim stating figures: 4 of 5 runs fell
// back. The dry run's `ask_count` came from the input (one claim sentence as two items), which AIV-P1-172 removed.
// @4 (AIV-P1-173): every source gets its ask even when it only names a role and its dates (or a degree): live, @3 left
// out a CV role line sent as the first item in 10 of 10 runs (`ask_count`); the evidence module no longer sends role lines.
export const DRAFT_REQUEST_VERSION = 'evidence.draftRequest@4';

const MAX_PHRASE_WORDS = 12;
const MAX_EXAMPLE_WORDS = 5;

export const DRAFT_REQUEST_SYSTEM = [
  "You help a recruiter ask a job candidate for evidence of their work. Each source is one of the candidate's open",
  'claims: work they described that nobody has been able to inspect yet. A line starting "Evidence that would show',
  'it:" is part of its source, never a claim of its own: it gives ideas for the examples. For each source (S1, S2 and',
  'so on), in the order given, write exactly one ask, even for a source that states only a role, its employer and',
  'dates, or a degree or certificate: then the phrase names the role or the qualification ("the QA lead role you',
  'held"). Each ask has:',
  `phrase, a noun phrase of at most ${MAX_PHRASE_WORDS} words naming the work the claim describes, addressed to the candidate as`,
  '"you" ("the Gulf Arabic evaluation set you described", "the cost-per-request reduction"), and citations, quoting the',
  "few words of that source the phrase names (at most 8, and never a person's name), copied exactly. Each ask cites",
  'its own source and no other.',
  'Then examples, once for the whole request: two or three kinds of thing the candidate could share, each a noun phrase',
  `of at most ${MAX_EXAMPLE_WORDS} words counting its article, such as "a dashboard export", "a document" and "a short`,
  'write-up" (three words each): name the kind of thing only, never what it shows, compares or covers.',
  'Name only the work the sources state: no other work, skill, competency or employer, and no person or candidate,',
  'not even one a source names: drop the name and every word joining it ("the saga library you wrote", never "you',
  'wrote with" anyone, never "you and" anyone, never a name\'s possessive). An answer whose phrase or example holds a',
  "word of a person's name a source gives is rejected. Write no figure a",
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

// A person a source names, by the words that join a person to the work: "with Arjun Menon", "with Omar", "alongside",
// "under", "ahead of", "reported to", "led by", "managed by", "mentored by", "colleague", "teammate", "manager",
// "mentor", "Arjun said", "Arjun and I"; a join word at a sentence's or bullet's start too ("With Omar, I shipped").
// The name is one or more capitalised words (with an Arabic particle: "Sara Al Qahtani", "Omar bin Khalid"). A word
// the sources also use as a thing, after an article or determiner ("with Python", then "the Python services"), is
// dropped. Words are compared ignoring case. This guards only the model's words: the template quotes each claim as
// recorded, and AIV-P1-039 refuses to send it until a person rewrites it.
// shortcut: not caught: a name with no join word ("Arjun Menon reviewed it", "built by Arjun"), "with the help of
// Arjun Menon", a name right after a full stop, in Arabic script (no capitals), in lower case or ALL CAPS ("with ARJUN
// MENON"); a hyphenated surname matches only its first part, which still refuses the ask. Refused though not a person:
// a product or place after a join word ("with Azure OpenAI", never used as a thing); compared ignoring case, a common
// word taken from one ("web", "next"); and a title such as "Dr". All only refuse, so that draft falls back to the
// template. Widen from pilot sources.
const NAME = String.raw`\p{Lu}\p{Ll}+(?:\s+(?:\p{Lu}\p{Ll}+|al|el|bin|bint|ibn|abu|de|van|von))*`;
// Only the join words ignore case: with a global `i`, \p{Lu} would match lower case too.
const JOINED = [
  String.raw`\b(?i:with|alongside|under|ahead of|reported to|led by|managed by|mentored by|colleagues?|teammates?|manager|mentor)\s+(${NAME})`,
  String.raw`(${NAME})\s+(?:said|says|and I)\b`,
].map((pattern) => new RegExp(pattern, 'gu'));
// A word used as a thing: one of the three after an article or determiner ("the Python services").
const THING_USE = /\b(?:the|a|an|our|their|this|that|these|those|its|my|your|his|her)((?:\s+\p{L}+){1,3})/giu;
const PARTICLES = new Set(['al', 'el', 'bin', 'bint', 'ibn', 'abu', 'de', 'van', 'von']);
const lettersOf = (text: string) => (text.match(/\p{L}+/gu) ?? []).map((word) => word.toLowerCase());
/** Every word of a name the sources state, in lower case (AIV-P1-038: an ask names no person, #102). */
export const namedWords = (texts: readonly string[]) => {
  const named = new Set<string>();
  const things = new Set<string>();
  for (const text of texts) {
    let rest = text;
    for (const pattern of JOINED) {
      for (const match of text.matchAll(pattern)) for (const word of lettersOf(match[1] ?? '')) named.add(word);
      // Every join blanked out, so "with my colleague Tarek" never reads Tarek as a thing after "my".
      rest = rest.replace(pattern, (joined) => ' '.repeat(joined.length));
    }
    for (const match of rest.matchAll(THING_USE)) for (const word of lettersOf(match[1] ?? '')) things.add(word);
  }
  return new Set([...named].filter((word) => !things.has(word) && !PARTICLES.has(word)));
};
const namesOne = (text: string, names: ReadonlySet<string>) => lettersOf(text).some((word) => names.has(word));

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
 * template. So is one whose phrase or example carries a word of a name the sources state (`names_person`). A label
 * listed for no item is left to the citation check (`unknown_citation`). Every property is required (Azure strict mode).
 */
export const draftRequestSchema = (sources: readonly Pick<Source, 'text'>[]) => {
  const items = sources.length;
  const names = namedWords(sources.map((s) => s.text));
  return z
    .object({
      asks: z.array(cited(z.object({ phrase: short(MAX_PHRASE_WORDS) }))),
      // A noun phrase with its article: live, @1 once returned JSON punctuation here.
      examples: z
        .array(short(MAX_EXAMPLE_WORDS).refine((t) => THING.test(t), rule('not_a_thing')))
        .min(2)
        .max(3),
    })
    .superRefine(({ asks, examples }, ctx) => {
      const named = (path: (string | number)[]) =>
        ctx.addIssue({ code: 'custom', path, message: 'names_person', params: { reason: 'names_person' } });
      asks.forEach(({ phrase }, i) => namesOne(phrase, names) && named(['asks', i, 'phrase']));
      examples.forEach((example, i) => namesOne(example, names) && named(['examples', i]));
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
};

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
  schema: draftRequestSchema(sources),
  sources,
});
