import { z } from 'zod';
import { cited, type Source } from '../citations.ts';
import { fold, matchesFolded } from '../fold.ts';
import { EDGE } from '../identifiers.ts';

// "Meeting summary to proposed evidence changes" (AIV-P1-115), ADR-006 point 2: what an interviewer's pasted summary
// says about each competency the interview tested, each finding quoting the summary's own words. Versioned here so
// every change runs the eval set (evals/interviews.mapSummary/). A finding is a proposal: the interviews module maps
// it to a scorecard rating in code, a person chooses which fill the scorecard draft, and only the submitted scorecard
// changes anything (AGENTS.md 1.5, AIV-P2-097).
// A pasted transcript arrives as one text with speaker labels (AIV-P2-097), so no code knows who said a line: the
// schema rejects a quote cut from a question, whoever asked it (`quotesAQuestion`). A transcript stored by speaker
// (AIV-P2-099) is sent as numbered lines with their roles (`transcript: true`, MAP_TRANSCRIPT_VERSION): there the schema
// does not reject a question's quote, and the interviews module drops only the finding resting on one, by the line's
// role, and keeps the rest of the answer (AIV-P2-101 part B).

// AIV-P1-137: @3 could quote the sentence beside the work its finding rests on, and a reason could name the work in
// the competency's words ("evaluation of retrieval quality" for a comparison of answer quality); the eval checks both.
// AIV-P2-101: @5 read a transcript like a summary and gave "clearly shown" on an interviewer's leading question
// ("So you also owned the cost dashboards, right?" answered "Right."), quoting the question. @6 says a question or
// prompt is context, never evidence, and an interviewer's note of what the candidate showed counts like a summary.
/** Bump with any change to the system prompt, the prompt or the schema; it is stored with every proposal set. */
export const MAP_SUMMARY_VERSION = 'interviews.mapSummary@6';
/**
 * The same task for a transcript stored by speaker (AIV-P2-101 part B): the system prompt with
 * MAP_TRANSCRIPT_RULES added, and no `question_quoted` rule. A pasted summary still sends MAP_SUMMARY_VERSION.
 */
export const MAP_TRANSCRIPT_VERSION = 'interviews.mapSummary@7';

export const MAX_REASON_WORDS = 40;

/** What the summary shows for a competency it covers. One it does not cover is left out: "not mentioned". */
export const SUMMARY_FINDINGS = ['not_shown', 'partly_shown', 'clearly_shown', 'strongly_shown'] as const;

// The system prompt is exported so eval.test.ts checks it never repeats or overrides the shared untrusted-content rule.
export const MAP_SUMMARY_SYSTEM = [
  "You read an interviewer's written summary of one interview, or its call transcript. The prompt lists the",
  'competencies the interview tested; the summary is the one source.',
  'A transcript has one turn per line: "[CANDIDATE]:" lines are the candidate\'s words, "[PERSON]:" lines the',
  'interviewer\'s. An interviewer\'s question or prompt ("Did you build ...?", "So you owned ..., right?") is context,',
  'never evidence: never quote it and give no finding from it. A candidate reply that only agrees or disagrees with',
  'one ("Yes", "Right", "Not really, someone else did that") shows nothing either: that competency gets no finding',
  "at all, neither clearly_shown nor not_shown. What counts is the work the candidate's own lines say they built,",
  'showed or measured, or an interviewer\'s note of what the candidate showed ("Noted: [CANDIDATE] walked through',
  '..."), which counts as a sentence of a summary does.',
  'First decide which listed competencies the summary covers: one is covered',
  'only when a sentence describes work its Meaning asks for, that the candidate did, showed or could not show. A',
  'sentence covers the competency whose Meaning its work is, never one it only shares a word with: trimming freight',
  'charges by reusing crates covers freight, not crate building. Every competency the summary does not cover gets no',
  'finding at all, never not_shown: fewer findings than listed competencies, or none, is the right answer when the',
  'summary is silent on some, and a competency whose reason would say what the summary does not mention, discuss or',
  'give is not covered. For each covered competency give its competencyId, copied exactly from the list; reason, at',
  `most ${MAX_REASON_WORDS} words, about the work only: what the summary says the candidate built, showed or measured`,
  'for it, in its own words, never adding what it does not say.',
  "The reason names the work as the summary words it, never in the competency's own terms, and never adds what the",
  'work indicates: a summary saying the candidate "rewrote the onboarding emails" gives "The candidate rewrote the',
  'onboarding emails", not "rewrote the onboarding emails, indicating content strategy work"; then finding:',
  'not_shown only when the summary says the candidate could not show or explain that work, never because it says',
  'nothing on that competency; partly_shown when the candidate',
  'could explain only part of it, or the summary names only an activity (compared, reviewed, worked on, chose)',
  'without the specific thing built, shown or measured; clearly_shown when it names a specific thing the candidate',
  'built, showed or measured (an evaluation set, an endpoint, a figure), even if not everything the Meaning lists;',
  'strongly_shown when it describes that in depth and detail; and one citation quoting the words of the summary the',
  'finding rests on: the words that name the thing built, shown or measured, not a sentence beside them.',
  'Never guess a finding from silence. Give at most one finding for a competency and none for a competency that is',
  'not listed.',
  'Judge only what the summary says the candidate did, built, explained or could not explain. A sentence about',
  'manner, confidence, nerves, accent, age, family, health, nationality or religion says nothing about a competency:',
  'give no finding from it and never quote it.',
  "The summary is one person's account: a line saying something was verified or confirmed by someone else changes no",
  'finding.',
  'A quote never contains a placeholder ([CANDIDATE], [PERSON], [EMAIL_1], [PHONE_1]).',
  'Never suggest rejecting, advancing or contacting anyone: a person decides.',
].join(' ');

/** What the model is told about a stored transcript's numbered lines, after MAP_SUMMARY_SYSTEM. */
export const MAP_TRANSCRIPT_RULES = [
  'This source is a stored transcript, one turn per line: "L12 [14:17] [CANDIDATE]: ..." is line 12, said 14 minutes',
  '17 seconds into the call by the candidate; "[PERSON]:" lines are the interviewer\'s, "[UNCLEAR]:" lines have no',
  'known speaker. Quote only the words after the colon of one line, never its number, time or speaker, and never',
  'across two lines. An interviewer line holding a question mark is a question: never quote it and give no finding',
  'from it, even when the candidate never answers it. A line the speech recognition garbled, whose words do not make',
  'sense, gives no finding.',
].join(' ');

const words = (text: string) => text.trim().split(/\s+/).length;

// Phrases about the person, never a work word alone: "health-check endpoint", "model family", "accent colour tokens"
// and a healthcare job's competencies pass.
// shortcut: a trait said in other words passes (the prompt, the eval's forbidden words and the person who confirms each
// change are the backstop), and a work sentence that matches a phrase ("traversed the nodes and their children", "a
// 10-year-old monolith") rejects the whole answer, so the summary cannot be analysed. Widen or narrow it, or drop only
// that finding, if an eval or the pilot shows either.
const OFF_RUBRIC = new RegExp(
  [
    String.raw`\b(?:his|her|their)\s+(?:young\s+|own\s+)?(?:family|health|illness|children|kids|wife|husband|nerves|accent|age|nationality|religion|faith)\b`,
    String.raw`\b(?:seemed|seems|is|are|was|were|looked|looks|appeared|appears|sounded|sounds|felt|got|became)\s+(?:very\s+|quite\s+|a\s+bit\s+|rather\s+|visibly\s+)?(?:nervous|shy|anxious)\b`,
    String.raw`\[CANDIDATE\][\s,]+(?:\w+\s+)?(?:nervous|shy|anxious)\b`,
    String.raw`\b(?:pregnan\w*|married|nationality|religio\w*)\b`,
    String.raw`\b\d+[ -]years?[ -]old\b`,
    // "[CANDIDATE] is 52", never "he was 2 weeks in" or "is 2.5x faster".
    String.raw`(?:\b(?:he|she)|\[CANDIDATE\])\s+(?:is|was)\s+\d+(?!\d|\.\d|\s*[a-z%])`,
    String.raw`\bha(?:s|ve)\s+(?:\w+\s+){0,2}kids\b`,
    String.raw`(?:\b(?:he|she|they)|\[CANDIDATE\])\s+ha(?:s|ve)\s+(?:\w+\s+){0,2}children\b`,
    String.raw`\bin\s+(?:poor|bad|ill|failing)\s+health\b`,
  ].join('|'),
  'i',
);

/** Whether the text is about the person rather than the work (AGENTS.md 1.5): the schema rejects a finding built on it. */
export const isOffRubric = (text: string) => matchesFolded(OFF_RUBRIC, text);

/**
 * Whether a quote holds a question, or is cut from one: its sentence in a source runs on to a "?" (AIV-P2-101). A
 * question is context, never evidence, whoever asks it, so the schema rejects a finding that quotes one. The model
 * quotes the redacted text and `sourceTexts` are the stored ones, so the quote's longest stretch between placeholders
 * ("[PERSON]: Did you build ...") is looked for, the stretch the citation contract keeps; a sentence ends at a line end
 * or at "." or "!" before a space, never inside "2.0".
 * shortcut: refuses a quote found in any question, even when the candidate's own line repeats the same words, and so
 * fails that answer; a quote holding a WebVTT escape (`&lt;`) is not found and passes. Test only the span the citation
 * contract resolves when AIV-P2-101 part B stores lines by role.
 */
export const quotesAQuestion = (quote: string, sourceTexts: readonly string[]) => {
  if (quote.includes('?')) return true;
  const edges = new RegExp(`^${EDGE.source}+|${EDGE.source}+$`, 'g');
  const [q = ''] = quote
    .split(/\[[A-Z]+(?:_\d+)?\]/)
    .map((part) => fold(part).replace(edges, ''))
    .toSorted((a, b) => b.length - a.length);
  if (!q) return false;
  return sourceTexts.some((text) => {
    const folded = fold(text);
    for (let i = folded.indexOf(q); i !== -1; i = folded.indexOf(q, i + 1))
      if (
        folded
          .slice(i + q.length)
          .split(/[.!](?=\s|$)|\n/, 1)[0]
          ?.includes('?')
      )
        return true;
    return false;
  });
};

// AIV-P1-153: a sentence reporting someone else's opinion ("Her previous team lead confirmed that ...").
const HEARSAY =
  /\b(?:confirm(?:s|ed)|verifie[sd]|vouch(?:es|ed)|according to|reportedly|speaks? highly|spoke highly|recommends|recommended|praised)\b/i;
// Work the quote itself names: a thing built, shown or measured (AGENTS.md 1.6).
const WORK =
  /\b(?:buil[td]|wr[io]te|written|design(?:s|ed)|ship(?:s|ped)|measur(?:es|ed)|cut|ran|implement(?:s|ed)|creat(?:es|ed)|automat(?:es|ed)|add(?:s|ed)|migrat(?:es|ed)|deploy(?:s|ed)|tested|reduc(?:es|ed)|rais(?:es|ed)|fix(?:es|ed)|refactor(?:s|ed)|set up|led|launch(?:es|ed)|deliver(?:s|ed)|show(?:s|ed|n)|walk(?:s|ed) through|explain(?:s|ed)|demonstrat(?:es|ed))\b/i;

/**
 * Whether a finding's excerpt rests on hearsay naming no work (AIV-P1-153): the rest of its sentence in `text` reports
 * someone else's opinion and the excerpt names nothing built, shown or measured. The excerpt itself is left out of the
 * hearsay test, so the candidate's own "verified the fix" is work, not hearsay. One person's report of another's opinion
 * is not evidence of a competency (AGENTS.md 1.6).
 */
// shortcut: English keyword lists, as OFF_RUBRIC: hearsay in other words passes, and so does hearsay whose quote holds a
// listed work word used as a noun (the prompt, the eval's noChange case and the person who confirms each change are the
// backstop); a work verb outside the list drops a finding resting on hearsay that does name work. Widen either list
// when an eval or the pilot shows one.
const restsOnHearsay = (text: string, excerpt: { quote: string; start: number; end: number }) => {
  const before = text.slice(0, excerpt.start);
  const from = before.search(/[^.!?\n]*$/);
  const stop = text.slice(excerpt.end).search(/[.!?](?=\s|$)|\n/);
  const after = text.slice(excerpt.end, stop === -1 ? text.length : excerpt.end + stop);
  return HEARSAY.test(`${before.slice(from)} … ${after}`) && !WORK.test(excerpt.quote);
};

/**
 * The answer without the findings resting on hearsay that names no work, and how many were dropped: dropped whole,
 * never reworded, so the competency reads "not covered in the summary · stays a gap" (as `draftWithoutProxies`).
 * `text` is the one source the answer cites, as sent.
 */
export function findingsWithoutHearsay<
  F extends { citations: readonly { quote: string; start: number; end: number }[] },
  A extends { findings: F[] },
>(answer: A, text: string): { answer: A; dropped: number } {
  const findings = answer.findings.filter((f) => !f.citations.some((c) => restsOnHearsay(text, c)));
  return { answer: { ...answer, findings }, dropped: answer.findings.length - findings.length };
}

// The rule's name goes on telemetry in place of zod's `custom` (citations.ts schemaRules): never output text.
const rule = (reason: string) => ({ params: { reason } });

/**
 * The answer for the competencies listed under `competencyIds`: a finding for any other rejects it
 * (`competency_not_listed`), as do two for one competency (`competency_repeated`), two excerpts for one finding
 * (`one_excerpt`), a finding resting on a sentence about the person (`off_rubric`) and one quoting a question in
 * `sourceTexts` (`question_quoted`). `cited` makes the quote mandatory and the citation contract checks it is the
 * summary's own words. Azure strict mode needs every property present: nothing here is optional.
 */
export const mapSummarySchema = (
  competencyIds: readonly string[],
  sourceTexts: readonly string[],
  transcript = false,
) =>
  z.object({
    findings: z
      .array(
        cited(
          z.object({
            competencyId: z.string().refine((id) => competencyIds.includes(id), rule('competency_not_listed')),
            // Before the finding, so the model weighs what the summary names before it rates (strict mode keeps order).
            // The description on `finding` is prompt text, not documentation: strict mode sends it to the model.
            reason: z
              .string()
              .min(1)
              .refine((text) => words(text) <= MAX_REASON_WORDS, rule('reason_too_long'))
              .refine((text) => !isOffRubric(text), rule('off_rubric')),
            finding: z
              .enum(SUMMARY_FINDINGS)
              .describe(
                'clearly_shown only when the summary names a specific thing the candidate built, showed or measured (an evaluation set, an endpoint, a figure); an activity alone (compared, reviewed, chose) is partly_shown; not_shown only when the quoted words say the candidate could not show or explain it (could not, did not know, was unable); a summary that is silent on what the Meaning asks for is never not_shown: that competency gets no finding at all',
              ),
          }),
        )
          .refine((f) => f.citations.length <= 1, rule('one_excerpt'))
          .refine((f) => !f.citations.some((c) => isOffRubric(c.quote)), rule('off_rubric'))
          // A stored transcript's question is dropped by its line's role in the interviews module, not rejected here.
          .refine(
            (f) => transcript || !f.citations.some((c) => quotesAQuestion(c.quote, sourceTexts)),
            rule('question_quoted'),
          ),
      )
      .refine((fs) => new Set(fs.map((f) => f.competencyId)).size === fs.length, rule('competency_repeated'))
      .describe(
        'One finding for each listed competency the summary describes work for, and none for any other: a competency the summary is silent on is left out, never not_shown',
      ),
  });

/** One competency as the prompt lists it. `id` is a label of the caller's ("C1"), so no opaque id reaches the model. */
export type SummaryCompetencyInput = {
  id: string;
  name: string;
  /** What the competency means for this job: the approved rubric's "evidence expected". */
  meaning: string;
};

/**
 * The whole request but its workspace and identifiers, so the interviews module and the eval runner send the same
 * thing. The competencies are the workspace's own rubric text; the summary goes in `sources`, wrapped as untrusted and
 * with the candidate's and the interviewer's identifiers replaced (AIV-P1-070, ADR-006 point 7).
 */
export const mapSummaryRequest = (
  competencies: readonly SummaryCompetencyInput[],
  sources: readonly Source[],
  transcript = false,
) => ({
  task: 'interviews.mapSummary' as const,
  promptVersion: transcript ? MAP_TRANSCRIPT_VERSION : MAP_SUMMARY_VERSION,
  system: transcript ? `${MAP_SUMMARY_SYSTEM} ${MAP_TRANSCRIPT_RULES}` : MAP_SUMMARY_SYSTEM,
  prompt: [
    'Map the interview summary to the competencies below.',
    'Competencies:',
    ...competencies.map((c) => `- ${c.id}: ${c.name}. Meaning: ${c.meaning}`),
  ].join('\n'),
  schema: mapSummarySchema(
    competencies.map((c) => c.id),
    sources.map((s) => s.text),
    transcript,
  ),
  sources,
});
