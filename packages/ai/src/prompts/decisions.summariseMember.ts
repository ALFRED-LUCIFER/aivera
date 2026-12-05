import { z } from 'zod';
import { cited, sourceLabel, type Source } from '../citations.ts';
import { NUMBER_WORDS, ONE_COUNT } from './assessment.explainRanking.ts';

// "A pack member's strengths, risks, Round 1 finding and recommendation" (AIV-P2-011), ADR-006 point 2: what the
// hiring owner reads on a decision pack's card, each statement citing the snapshot's facts or an excerpt of the work.
// Generated once per member when the member joins the pack (the decisions module's worker job), never inside a page
// request. Versioned here so every change runs the eval set (evals/decisions.summariseMember/). The recommendation is
// advice for a person: it never moves a stage, and it can only be to advance or to hold while a gap is closed, never to
// reject (AGENTS.md 1.5, 1.6).

/** Bump with any change to the system prompt, the prompt or the schema; it is stored with every summary. */
// @2 (AIV-P2-011 review): a strength states what its excerpt states, in its words; @1 asked what the candidate "built,
// ran or measured", and its live answer for Arjun Menon called a design and runbook a service he built and ran.
// @3: a strength that names a competency cites the facts line naming it (checked in code, `competency_uncited`); @2's
// answers named one with only the excerpt cited, which the judge passed. The focus is a noun phrase, which the card
// reads as "look into <focus> next", and a counting word is named in the number rule.
// @4 (AIV-P2-092): one strength per excerpt, and never one resting on the facts alone. Live, @3 wrote a second
// strength from the facts alone for a candidate with one excerpt, which `not_backed` rejects whole: the card failed in 5
// of 8 runs. A strength may still rest on Round 1 notes: after a scorecard a level can be backed by the interview alone,
// and forbidding it rejected that candidate's card in 8 of 8 runs.
// @5 (AIV-P1-173): the strength rule names the sources by their `kind` attribute (never `kind="cv"`, and with no
// repository or document, an `interview` note), and a number word in an excerpt is left out, not copied. Live, @4
// wrote both strengths from CV lines for a member with a CV and Round 1 notes, one copying "two" (`not_backed`,
// `number_word`): 5 of 5 runs for each of two such members failed, as on the 29 Nov dev dry run. Risks are two when
// the facts name two or more gaps: with only the strength rule changed, a CV-only member's card named one risk and
// left its claims out. The prompt also asks for the heaviest first; the order is not checked in code.
// @6 (AIV-P1-178, AIV-P2-093): a strength is about a backed competency only, one per competency, heaviest first; a
// claimed one is a risk; there is a risk for every open gap, no longer at most two (checked in code, `gap_skipped`):
// asked for the heaviest two, the model left a heavier gap off for a lighter claim in 5 of 6 runs; a level the Round 1
// interview alone backs gives a strength on its notes, never on the facts line. Live, @4 wrote strengths on CV claims
// beside one scorecard-backed competency (`not_backed` on both attempts) and left a heavier gap off for a lighter one.
// The facts now name an interview-only level and never call it work. On @6, 70 of 72 live runs (12 cases, 6 each) passed.
// @7 (AIV-P1-215): neutral strengths must not introduce an intensifier absent from the excerpt.
// @8 (AIV-P1-215): the schema refuses more strengths than facts lines saying work or the Round 1 interview shows a
// level (`too_many_strengths`), and the strength rule opens with that count, where @7 opened with "at most two". Live,
// @7 wrote a second strength beside one interview-backed competency (daniel-mostly-claims): from the same notes, which
// the judge failed on main (run 47090668524), or on a CV line (`not_backed`, 1 of 18 first attempts). The schema check
// alone, with the old opening, refused hala-one-excerpt's repo-plus-interview pair on both attempts. On @8, 48 of 48
// live runs (12 cases 3 each, daniel and hala 6 more each) passed with no retry.
// @9 (AIV-P1-270, owner decision of 5 Dec 2026): the action is "advance" only when the need is met on at least half of
// the weight and the first facts line names no mandatory competency short of the need; with one, "hold", and the focus
// is the evidence missing for the first one named (the heaviest), checked in code (`mandatory_focus`). The facts lines
// now mark mandatory competencies. The stored action is still decided in code (summary.ts `recommendedAction`).
// Live, the longer first facts line made the model add a second strength from Round 1 notes for a member with one
// backed competency (`too_many_strengths`, 4 of 4 runs of hala-one-excerpt): the notes now give a strength only when
// a facts line says the interview shows a level (5 of 5 runs passed).
export const SUMMARISE_MEMBER_VERSION = 'decisions.summariseMember@9';

/** Advance to the next round, or hold while the gap the focus names is closed. Never reject: thin evidence is a gap. */
export const RECOMMENDATIONS = ['advance', 'hold'] as const;

export const MAX_STATEMENT_WORDS = 30;

const SUMMARISE_MEMBER_SYSTEM = [
  "You prepare one candidate's card in a decision pack for a hiring owner. The first source is the facts of the",
  "candidate's assessment, one line per competency, and a line saying how much of the weight the work, and apart",
  'from it the Round 1 interview alone, meets the need on, and naming any mandatory competency that is short of the',
  'need (a line says "mandatory" when the job requires its competency). The other sources are excerpts of the evidence:',
  'repositories, documents, references, the CV and Round 1 interview notes. Write, each statement citing the sources',
  'it rests on with an exact quote:',
  'strengths: one statement for each competency whose facts line says work or the Round 1 interview shows a level,',
  'and no more (at most two), each about one excerpt of inspected work or the Round 1 notes: a source after',
  'the first whose kind is repo, document, reference or interview, never one whose kind is cv (a CV line is the',
  "candidate's own claim, however well it reads): what that excerpt states, in its words, shortened to the word limit. Its first",
  'citation quotes that excerpt; a strength',
  'without one is rejected. One strength per excerpt, from the excerpts behind the first backed competencies in the',
  'order the facts list them, and',
  'each about a different backed competency: never more strengths than facts lines saying work or the Round 1 interview shows a level (with one such line, one strength), its first citation never the',
  'facts); only for a competency whose facts line says work or the',
  'Round 1 interview shows a level: when no facts line says so, strengths is an empty list. A CV line or a facts line',
  'alone is never a strength, and never restate a facts line as one, nor in the Round 1 finding: say what',
  'the work or the notes state, starting with what the candidate did, never with "The Round 1 interview notes". For a competency whose facts line says the Round 1 interview shows its level, the',
  'strength is about the Round 1 notes: its first citation quotes those notes, never the facts. When no facts line',
  'says the Round 1 interview shows a level, the Round 1 notes give no strength: they go in round1 only. A competency the',
  'facts call a claim or with no evidence yet is a risk, never a',
  'strength. A facts line is never a strength of its own, not even a second one about a competency already covered. If a strength also names the competency, its second citation quotes the facts line naming that',
  'competency; naming a competency without that line is rejected. It states nothing the excerpt does not:',
  'no other activity, role, scale or result, no adjective or adverb of your own about the work or its quality, and',
  'nothing about the person. Use the concrete action and its object without intensifiers such as strong, extensive',
  'or significant: say "wrote tests for the payments API";',
  'risks: one statement for every open competency (its facts line says a claim, short of the need, or no evidence',
  'yet), in the order the facts list them, none left out: each naming that competency, saying the one state its own',
  'line gives and never the others, and citing that line. For a claim, write "<competency> is a claim with nothing',
  'to inspect." A CV can state the work, but the facts still decide whether it is a claim. Use "no evidence yet" only',
  'for that exact state in the facts, and never say someone did not show or do work described in a CV claim;',
  'round1: one statement on what a Round 1 interview note says the candidate showed (with several, the first), in',
  'its words shortened to the word limit, citing only',
  'those notes: never a level, a share or a facts line, and never the words of a strength; or null when there are no',
  'interview notes;',
  'recommendation: action "advance" when the first facts line says the need is met on at least half of the weight (in',
  'all, when it gives a total) and names no mandatory competency short of the need, otherwise "hold"; focus, the gap',
  'from the facts to look into next, as a noun phrase with no verb and no full stop (the competency, or the evidence',
  'missing for it), or null; when the first facts line names a mandatory competency short of the need, the focus is',
  'never null: it names a competency that line names, by its name as the facts write it (a focus naming none',
  'of them is rejected); cite the facts lines the recommendation rests on.',
  `Each statement is at most ${MAX_STATEMENT_WORDS} words and says only what the sources it cites state. Never call`,
  'anything verified, proven or confirmed: say "independently checked" only where the facts say so.',
  'Never write a number word or a word that counts ("both", "one of", "single", "twice"), even one an excerpt uses:',
  'leave it out ("teams", never "two teams"); one risk names one competency. A figure (a',
  'count, a level, a share of the weight) may appear only copied exactly from a',
  'quote the same statement cites.',
  'Refer to the candidate as "the candidate", never by name, and never quote a placeholder ([CANDIDATE], [EMAIL_1]).',
  'Judge only the evidence of the work, never the person.',
  'Never advise rejecting, hiring or advancing anyone in a statement or the focus: the action is the only',
  'recommendation, and a person decides.',
].join(' ');

const words = (text: string) => text.trim().split(/\s+/).length;
// The rule's name goes on telemetry in place of zod's `custom` (citations.ts schemaRules): never output text.
const rule = (reason: string) => ({ params: { reason } });

// Rule 1.6: nothing is called verified, proven or confirmed ("unproven" is fine: it says the opposite).
const OVERSTATES = /\bverif|\bproven\b|\bconfirm/i;
// Rule 1.5: the action enum is the only advice; no statement or focus decides for the hiring owner.
const ADVICE = /\b(?:reject\w*|hire[sd]?|hiring|unsuitable|advanc\w*|move\s+forward|next\s+round)\b/i;
// A figure: a run of letters and digits that holds a digit ("412", "p95", "1,200"), as explainRanking reads one.
const FIGURE = /[\p{L}\p{N}]*\p{N}(?:[.,]\p{N}|[\p{L}\p{N}])*/gu;

const text = z
  .string()
  .min(1)
  .refine((t) => words(t) <= MAX_STATEMENT_WORDS, rule('too_long'))
  .refine((t) => !NUMBER_WORDS.test(t) && !ONE_COUNT.test(t), rule('number_word'))
  .refine((t) => !OVERSTATES.test(t), rule('overstates'))
  .refine((t) => !ADVICE.test(t), rule('advice'));

/** Every figure in `text` is one a citation of the same statement quotes, so no number is the model's own. */
// "Round 1" and "Round 2" name the interview rounds, not a figure of the candidate's.
export const figuresQuoted = (written: string, quotes: readonly string[]) => {
  const quoted = new Set(quotes.flatMap((q) => q.match(FIGURE) ?? []));
  return (written.replace(/\bRound \d\b/g, '').match(FIGURE) ?? []).every((figure) => quoted.has(figure));
};

const quotes = (s: { citations: { quote: string }[] }) => s.citations.map((c) => c.quote);
const statement = cited(z.object({ text })).refine((s) => figuresQuoted(s.text, quotes(s)), rule('figure_not_quoted'));

/** Azure strict mode needs every property present: nothing here is optional, `round1` and `focus` are nullable. */
// shortcut: covers observed intensifiers; add a word when a live case finds another unsupported one.
const EMPHASIS = /\b(?:strong(?:ly)?|extensiv(?:e|ely)|significant(?:ly)?|substantial(?:ly)?|exceptional(?:ly)?)\b/gi;
const strength = statement.refine((s) => {
  const quoted = new Set(s.citations[0]?.quote.toLowerCase().match(EMPHASIS) ?? []);
  return (s.text.toLowerCase().match(EMPHASIS) ?? []).every((word) => quoted.has(word));
}, rule('unquoted_emphasis'));

export const summariseMemberSchema = z.object({
  strengths: z.array(strength).max(2),
  risks: z.array(statement),
  round1: statement.nullable(),
  recommendation: cited(z.object({ action: z.enum(RECOMMENDATIONS), focus: text.nullable() })).refine(
    (r) => figuresQuoted(r.focus ?? '', quotes(r)),
    rule('figure_not_quoted'),
  ),
});

const cites = (s: { citations: { sourceId: string }[] }, among: ReadonlySet<string>) =>
  s.citations.some((c) => among.has(c.sourceId));

// A facts line on which inspected work or the Round 1 interview shows a level (summary.ts sourcesOf): only such a
// competency may have a strength.
const BACKED = /\b(?:work|Round 1 interview) shows level \d/;

/**
 * The schema for one request, over the labels the model sees: a strength's first citation is inspected work (a source
 * that is neither the facts nor the CV) and, when it names a competency, it cites the facts line that names it; the
 * risks name every open gap the facts list; the focus names a mandatory competency short of the need when the facts
 * name one; and the Round 1 finding is null without interview notes and cites them otherwise. These request-specific refinements run after model output.
 */
const schemaFor = (sources: readonly Source[]) => {
  const labels = (keep: (s: Source, i: number) => boolean) =>
    new Set(sources.flatMap((s, i) => (keep(s, i) ? [sourceLabel(i)] : [])));
  const work = labels((s, i) => i > 0 && s.kind !== 'cv');
  const interview = labels((s) => s.kind === 'interview');
  // The competencies the facts name, one per line ("<name>, 25% of the weight, needs level 4: ...", with "mandatory, "
  // before the weight when the job requires it), each matched as a whole phrase, so a short name ("AI", "Go") inside a
  // word ("maintains", "algorithm") is not a mention of it.
  const lines = (sources[0]?.text ?? '').split('\n').flatMap((line) => {
    const [, name = '', mandatory, weight = '0', shows = ''] =
      /^(.+?)(, mandatory)?, (\d+)% of the weight, needs level \d+: (.*)$/.exec(line) ?? [];
    if (!name) return [];
    const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return {
      name: new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'iu'),
      weight: Number(weight),
      open: !shows.includes('which meets the need'),
      mandatory: mandatory !== undefined,
    };
  });
  const competencies = lines.map((l) => l.name);
  const open = lines.filter((l) => l.open);
  const facts = sourceLabel(0);
  const allowed = (sources[0]?.text ?? '').split('\n').filter((line) => BACKED.test(line)).length;
  // The mandatory competencies short of the need: the stored action is "hold" for them (summary.ts recommendedAction).
  const mandatoryGaps = open.filter((gap) => gap.mandatory);
  return summariseMemberSchema.superRefine(({ strengths, risks, round1, recommendation }, ctx) => {
    // AIV-P1-270: the card's "hold, and look into <focus> next" names the mandatory evidence to ask for, never a
    // lighter or desirable gap in its place.
    if (mandatoryGaps.length > 0 && !mandatoryGaps.some((gap) => gap.name.test(recommendation.focus ?? '')))
      ctx.addIssue({
        code: 'custom',
        path: ['recommendation', 'focus'],
        message: 'names a mandatory competency short of the need',
        params: { reason: 'mandatory_focus' },
      });
    // One strength per competency work or the Round 1 interview shows a level for, so none is split or made up.
    if (strengths.length > allowed)
      ctx.addIssue({
        code: 'custom',
        path: ['strengths'],
        message: 'one strength per backed competency',
        params: { reason: 'too_many_strengths' },
      });
    strengths.forEach((s, i) => {
      // The first citation is the excerpt the strength is about; the facts line, if any, follows it.
      if (!work.has(s.citations[0]?.sourceId ?? ''))
        ctx.addIssue({
          code: 'custom',
          path: ['strengths', i],
          message: 'cites work',
          params: { reason: 'not_backed' },
        });
      // That the work backs a competency is the assessment's fact, so a strength naming one cites the line naming it.
      const named = competencies.filter((name) => name.test(s.text));
      const quoted = s.citations.filter((c) => c.sourceId === facts).map((c) => c.quote);
      if (named.some((name) => !quoted.some((quote) => name.test(quote))))
        ctx.addIssue({
          code: 'custom',
          path: ['strengths', i],
          message: 'cites the facts line of a competency it names',
          params: { reason: 'competency_uncited' },
        });
    });
    // Every open gap is on the card (AIV-P2-093), one risk each, so the heaviest is never the one left off. A risk names a gap in its words or by the facts line it cites, so a shortened name
    // ("Arabic NLP") citing the line still counts.
    const named = open.filter((gap) =>
      risks.some(
        (r) => gap.name.test(r.text) || r.citations.some((c) => c.sourceId === facts && gap.name.test(c.quote)),
      ),
    );
    const left = open.filter((gap) => !named.includes(gap));
    if (left.length > 0 || risks.length < open.length)
      ctx.addIssue({
        code: 'custom',
        path: ['risks'],
        message: 'names every open gap',
        params: { reason: 'gap_skipped' },
      });
    // With no notes given, any finding cites none of them.
    if (round1 && !cites(round1, interview))
      ctx.addIssue({ code: 'custom', path: ['round1'], message: 'cites the notes', params: { reason: 'not_round1' } });
  });
};

/**
 * The whole request but its workspace and identifiers, so the decisions module and the eval runner send the same thing:
 * the facts source first, then the excerpts (an interview note as kind `interview`).
 */
export const summariseMemberRequest = (sources: readonly Source[]) => ({
  task: 'decisions.summariseMember' as const,
  promptVersion: SUMMARISE_MEMBER_VERSION,
  system: SUMMARISE_MEMBER_SYSTEM,
  prompt: "Prepare the candidate's card from the facts source and the excerpts.",
  schema: schemaFor(sources),
  sources,
});
