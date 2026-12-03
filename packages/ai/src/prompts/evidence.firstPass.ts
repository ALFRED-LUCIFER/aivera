import { z } from 'zod';
import { cited, sourceLabel, type Source } from '../citations.ts';
import { figuresQuoted } from './assessment.explainRanking.ts';

// "What it rests on" (AIV-P1-020), ADR-006 point 2: one short line beside a new application's first pass, saying what
// its must-haves rest on and citing the excerpts it names. Code decides which must-haves are backed (Medium or Strong
// inspectable work) and which rest on a claim, and the suggested next step; the model only words the line. Versioned
// here so every change runs the eval set (evals/evidence.firstPass/). It orders attention; it never advises on anyone
// (AGENTS.md 1.5).

/** Bump with any change to the system prompt, the prompt or the schema. */
// @2 (AIV-P1-215): a mixed line must cite both inspected work and the separate claim.
export const FIRST_PASS_VERSION = 'evidence.firstPass@2';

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
  'line. Cite each sentence separately, with a short quote of the words it uses. For mixed evidence, include a citation',
  'from a source labelled backed for the work sentence and one labelled claim for the claim sentence. For example,',
  'for S1-backed tests and an S2 claim of production use, write "Wrote tests. Production use is a claim." and cite',
  'both S1 and S2. A figure (a count, or a term',
  'that holds a digit) may appear only copied exactly from a source the line cites, inside its quote. Say only what the',
  'sources state: no judgement of size, importance or quality. Never call anything verified, proven or confirmed, and',
  'never call a claim backed or inspectable. Refer to the candidate as "the candidate" or not at all, never by name.',
  'Never recommend rejecting, advancing or contacting anyone: a person decides.',
].join(' ');

const rule = (reason: string) => ({ params: { reason } });
// shortcut: checks the claim label, while the judge checks which words it applies to. Revisit if the model mislabels clauses.
const CLAIM_LABEL = /\b(?:is|are|remains?|rests? on) (?:a )?claims?\b/i;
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
export const firstPassRequest = (input: FirstPassInput, sources: readonly Source[]) => {
  const labels = new Map(sources.map((source, index) => [source.id, sourceLabel(index)]));
  const labelsFor = (status: 'backed' | 'claim') =>
    new Set(
      input.mustHaves.flatMap((m) => {
        const label = m.sourceId && labels.get(m.sourceId);
        return m.status === status && label ? [label] : [];
      }),
    );
  const backed = labelsFor('backed');
  const claims = labelsFor('claim');
  const separateClaims = new Set([...claims].filter((label) => !backed.has(label)));
  const mixed = backed.size > 0 && separateClaims.size > 0;
  const schema = firstPassSchema
    .refine(
      ({ restsOn }) =>
        !mixed ||
        (restsOn.citations.some((c) => backed.has(c.sourceId)) &&
          restsOn.citations.some((c) => separateClaims.has(c.sourceId))),
      { path: ['restsOn', 'citations'], ...rule('missing_evidence_kind') },
    )
    .refine(({ restsOn }) => !mixed || CLAIM_LABEL.test(restsOn.text), {
      path: ['restsOn', 'text'],
      ...rule('claim_unlabelled'),
    });
  return {
    task: 'evidence.firstPass' as const,
    promptVersion: FIRST_PASS_VERSION,
    system: FIRST_PASS_SYSTEM,
    prompt: [
      "The job's must-haves:",
      ...input.mustHaves.map((m) => {
        const label = m.sourceId && labels.get(m.sourceId);
        return `- ${m.name}: ${RESTS_ON[m.status]}${label ? ` (${label})` : ''}`;
      }),
      backed.size > 1 && !mixed
        ? 'Use short fragments taken from the inspected evidence. Aim for 12–16 words total and put extra detail in the quotes.'
        : 'Write the line from the sources.',
    ].join('\n'),
    schema,
    sources,
  };
};
