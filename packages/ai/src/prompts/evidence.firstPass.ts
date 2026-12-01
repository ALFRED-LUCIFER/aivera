import { z } from 'zod';
import { cited, sourceLabel, type Source } from '../citations.ts';
import { figuresQuoted } from './assessment.explainRanking.ts';

// "What it rests on" (AIV-P1-020), ADR-006 point 2: one short line beside a new application's first pass, saying what
// its must-haves rest on and citing the excerpts it names. Code decides which must-haves are backed (Medium or Strong
// inspectable work) and which rest on a claim, and the suggested next step; the model only words the line. Versioned
// here so every change runs the eval set (evals/evidence.firstPass/). It orders attention; it never advises on anyone
// (AGENTS.md 1.5).

/** Bump with any change to the system prompt, the prompt or the schema. */
export const FIRST_PASS_VERSION = 'evidence.firstPass@1';

const MAX_WORDS = 20;

export const FIRST_PASS_SYSTEM = [
  "You write one short line for a recruiter's inbox: what a job candidate's first pass rests on. The prompt lists the",
  "job's must-haves, each backed by inspectable work, resting on a claim, or with no evidence yet, and the source",
  `behind it; the sources are excerpts of the candidate's evidence. Write at most two short sentences, ${MAX_WORDS} words in`,
  `all, like "148 of 171 test cases in checkout-e2e are the candidate's." or "RAG repository with an evaluation set.`,
  'Production use is a claim." The first sentence, at most 12 words and starting with a capital letter, names only the',
  'inspectable work, shortened from its source. When a must-have rests on a claim, a second sentence says in two or',
  'three words what is still a claim, and nothing a claim states appears in the first sentence. Never list',
  'the must-haves by name, never copy a whole sentence of a source and never write a source label such as S1 in the',
  'line. Cite every source the line names, each with a short quote of the words it uses. A figure (a count, or a term',
  'that holds a digit) may appear only copied exactly from a source the line cites, inside its quote. Say only what the',
  'sources state: no judgement of size, importance or quality. Never call anything verified, proven or confirmed, and',
  'never call a claim backed or inspectable. Refer to the candidate as "the candidate" or not at all, never by name.',
  'Never recommend rejecting, advancing or contacting anyone: a person decides.',
].join(' ');

const rule = (reason: string) => ({ params: { reason } });
const JUDGEMENT = /\b(?:verified|proven|confirmed|reject\w*|advanc\w*|hire\w*)\b/i;

export const firstPassSchema = z.object({
  restsOn: cited(z.object({ text: z.string().min(1) }))
    .refine(({ text }) => text.trim().split(/\s+/).length <= MAX_WORDS, rule('too_long'))
    .refine(({ text }) => !JUDGEMENT.test(text), rule('judgement'))
    .refine(
      ({ text, citations }) =>
        figuresQuoted(
          text,
          citations.map((c) => c.quote),
        ),
      rule('figure_not_quoted'),
    ),
});

/**
 * The job's must-haves the first pass shows, by name, with what each rests on (the assessment module decides) and the
 * id of the source behind it, one of the request's `sources`; none for a must-have with no evidence.
 */
export type FirstPassInput = {
  mustHaves: readonly { name: string; status: 'backed' | 'claim' | 'none'; sourceId?: string | undefined }[];
};

const RESTS_ON = { backed: 'backed by inspectable work', claim: 'rests on a claim', none: 'no evidence yet' } as const;

/** The whole request but its workspace and identifiers: `sources` are the excerpts behind the must-haves. */
export const firstPassRequest = (input: FirstPassInput, sources: readonly Source[]) => ({
  task: 'evidence.firstPass' as const,
  promptVersion: FIRST_PASS_VERSION,
  system: FIRST_PASS_SYSTEM,
  prompt: [
    "The job's must-haves:",
    ...input.mustHaves.map((m) => {
      const index = sources.findIndex((source) => source.id === m.sourceId);
      return `- ${m.name}: ${RESTS_ON[m.status]}${index < 0 ? '' : ` (${sourceLabel(index)})`}`;
    }),
    'Write the line from the sources.',
  ].join('\n'),
  schema: firstPassSchema,
  sources,
});
