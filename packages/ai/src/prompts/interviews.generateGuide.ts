import { z } from 'zod';
import { cited, sourceLabel, type Source } from '../citations.ts';
import { asksProtectedTrait } from './assessment.suggestQuestions.ts';

// "Interview guide from evidence gaps" (AIV-P2-003), ADR-006 point 2: for at most three of an interview's evidence
// gaps, a candidate-facing description, two or three questions and one optional live task with its AI-use policy,
// each citing the evidence it probes, grounded in the approved rubric's meaning of the competency and the job's domain
// pack. Question structure adapted from FoloUp's generate-questions.ts (MIT, THIRD_PARTY_NOTICES.md): open-ended, at
// most 30 words; a description of at most 50 words. A guide is guidance for a person: it changes no score, stage or
// rank (AGENTS.md 1.5). A citation of a source the model was not given rejects the whole answer, which is asked for
// once more (the ticket's rule), unlike the profile's suggested questions (AIV-P1-158), which drop the one question.
// Its own prompt, not assessment.suggestQuestions': the guide must carry the rubric's meaning, which @7 left out.
/** Bump with any change to the system prompt, the prompt or the schema; it is stored with every guide. */
export const GENERATE_GUIDE_VERSION = 'interviews.generateGuide@1';

export const MAX_GUIDE_QUESTION_WORDS = 30;
export const MAX_GUIDE_NOTE_WORDS = 25;
export const MAX_DESCRIPTION_WORDS = 50;
export const MAX_TASK_WORDS = 120;
export const TASK_MINUTES = { min: 5, max: 20 } as const;
export const AI_POLICIES = ['allowed_with_disclosure', 'not_allowed'] as const;
/** How a probe for an "I cannot share this" answer starts (carried over from AIV-P1-042). */
export const PROBE_START = 'Walk through';
export const MAX_PROBE_WORDS = 12;

// The system prompt is exported so eval.test.ts checks it never repeats or overrides the shared untrusted-content rule.
export const GENERATE_GUIDE_SYSTEM = [
  'You write the interview guide for one interview. The prompt lists the job, its domain pack and the gaps in one',
  "candidate's evidence the interview tests: competencies whose evidence is below the level the job needs, or rests",
  'on a claim nobody has inspected, each with what the competency means for this job. For each gap give its',
  'competencyId, copied exactly from the list, and:',
  `questions, two or three, each an open question of at most ${MAX_GUIDE_QUESTION_WORDS} words that starts with How, What, Which, Why,`,
  '"Walk me through", "Describe" or "Tell me about", never one a yes or a no answers. Each asks about depth, problem',
  "solving and hands-on work in this job's domain and on the cited line: a payments role is asked about",
  'authorisation, declines, retries or reconciliation, never "tell me about a challenge you faced". When the cited',
  'line states figures, the first question writes each of them exactly as the line does ("How were the 9% and the 4%',
  'measured, on which data, and what did you do yourself?"). Every question names the tool, system, figure or task',
  'of its cited line in its own words and fits no other candidate. At least one question asks for the thing the',
  'gap\'s notes say would change the evidence (for "the evaluation set and how its answers were graded": "How was',
  'the evaluation set built, and how were its answers graded?"), or, with no such note, what its limit says is',
  'missing. A question never speaks of "your evidence", "your claim", a level or a score: it asks about the work',
  'itself. The name of an employer,',
  'client, school or other organisation is never in a question or a note: say "that client", "that role" or "that',
  `team". Each question has strongAnswer and weakAnswer, at most ${MAX_GUIDE_NOTE_WORDS} words each, naming what an answer must show`,
  'about the cited evidence (never calling an answer vague or generic), and citations.',
  `description, at most ${MAX_DESCRIPTION_WORDS} words to the candidate, in the second person ("In this part you will walk us`,
  'through ..."), saying what this part of the interview covers in the job\'s domain. It never states a score, a',
  'strength, a level, a source label, the words "gap", "claim", "proven" or "verified", or any judgement.',
  'liveTask, one short task the candidate can work through in the interview; give one for every gap whose work can be',
  'practised in 5 to 20 minutes, and null only when it cannot:',
  `scenario, at most ${MAX_TASK_WORDS} words, about this job's domain and the cited evidence, with made-up data only and never`,
  `real or unpaid production work for anyone; minutes, a whole number from ${TASK_MINUTES.min} to ${TASK_MINUTES.max}; aiPolicy,`,
  '"allowed_with_disclosure" when using an AI assistant would not hide what the task tests, else "not_allowed";',
  'citations, quoting the evidence it probes, as a question does.',
  `A gap marked "Cannot share" is one the candidate chose to walk through in the interview: its first question starts`,
  `"${PROBE_START} " and names only the thing the cited line says they built or did, in at most ${MAX_PROBE_WORDS} words, with no`,
  'figure, team or detail of the line, as',
  `"${PROBE_START} the Gulf Arabic evaluation set" for a line about building an evaluation set in Gulf Arabic.`,
  'Citations quote a source listed under that gap\'s "Cite only": the few words or numbers the question or task rests',
  'on (at most 12 words), from a single line, copied as one unbroken run exactly as written. A source listed under',
  '"Notes to aim the questions" may aim a question but is never cited. A quote never contains a placeholder',
  '([CANDIDATE], [EMAIL_1]). Address the candidate as "you" and never by name.',
  'Give a guide entry only for the listed gaps. Ask only about the work and the evidence. Never ask about age,',
  'nationality, religion, family, health, gender or any other personal trait, and never suggest rejecting, advancing',
  'or contacting anyone: a person decides.',
].join(' ');

const words = (text: string) => text.trim().split(/\s+/).length;
// The rule's name goes on telemetry in place of zod's `custom` (citations.ts schemaRules): never output text.
const rule = (reason: string) => ({ params: { reason } });
const issue = (path: (string | number)[], reason: string) =>
  ({ code: 'custom', path, message: reason, params: { reason } }) as const;

// A question that opens with an auxiliary verb ("Did you build the evaluation set?") is answered with yes or no.
const CLOSED =
  /^\W*(?:did|do|does|is|are|was|were|have|has|had|can|could|would|will|should|shall|may|might|am)(?:n't)?\b/i;
// A question asks about the work, never about how Credalent rates it ("beyond your current claim", "evidence level").
const ABOUT_EVIDENCE =
  /\b(?:your (?:current )?(?:claims?|evidence)|evidence level|claimed level|backed score|scores?)\b/i;
// A description tells the candidate what the part covers; it never judges them or names how Credalent weighs work.
const JUDGEMENT =
  /\b(?:scores?|scored|backed|strengths?|strong|weak|provenance|gaps?|claims?|claimed|verified|unverified|proven|unproven|corroborated|doubts?|lacks?|lacking)\b/i;

/** Whether a candidate-facing description judges or labels the candidate's evidence (`description_judgement`). */
export const judgesCandidate = (text: string) => JUDGEMENT.test(text);

const note = z
  .string()
  .min(1)
  .refine((text) => words(text) <= MAX_GUIDE_NOTE_WORDS, rule('note_too_long'));

const question = cited(
  z.object({
    text: z
      .string()
      .min(1)
      .refine((text) => words(text) <= MAX_GUIDE_QUESTION_WORDS, rule('question_too_long'))
      .refine((text) => !CLOSED.test(text), rule('question_not_open'))
      .refine((text) => !ABOUT_EVIDENCE.test(text), rule('question_judgement'))
      .refine((text) => !asksProtectedTrait(text), rule('protected_trait')),
    strongAnswer: note,
    weakAnswer: note,
  }),
);

const liveTask = cited(
  z.object({
    scenario: z
      .string()
      .min(1)
      .refine((text) => words(text) <= MAX_TASK_WORDS, rule('task_too_long'))
      .refine((text) => !asksProtectedTrait(text), rule('protected_trait')),
    minutes: z.number().int().min(TASK_MINUTES.min).max(TASK_MINUTES.max),
    aiPolicy: z.enum(AI_POLICIES),
  }),
).nullable();

/**
 * The guide for the listed gaps. Rejected, so the client asks once more, rather than trimmed (AGENTS.md 1.6, 3.7): a
 * structure rule (`question_too_long`, `question_not_open`, `description_too_long`, `description_judgement`,
 * `task_too_long`, `protected_trait`), a competency that is no listed gap (`competency_not_gap`), a listed gap left out
 * (`gap_missing`) or answered twice (`gap_repeated`), a question or task citing another gap's evidence or its notes
 * (`citation_not_gap`), and a "Cannot share" gap whose first question is no "Walk through" probe (`probe_missing`).
 * Azure strict mode needs every property present: nothing here is optional (client.ts generateStructured).
 */
export const generateGuideSchema = (
  gaps: readonly { id: string; citable: readonly string[]; notes?: readonly string[]; cannotShare: boolean }[],
) => {
  const own = new Map(gaps.map((g) => [g.id, new Set(g.citable)]));
  const listed = new Set(gaps.flatMap((g) => [...g.citable, ...(g.notes ?? [])]));
  const probes = new Set(gaps.filter((g) => g.cannotShare).map((g) => g.id));
  const description = z
    .string()
    .min(1)
    .refine((text) => words(text) <= MAX_DESCRIPTION_WORDS, rule('description_too_long'))
    .refine((text) => !judgesCandidate(text), rule('description_judgement'));
  return z
    .object({
      gaps: z
        .array(
          z.object({
            competencyId: z.string().refine((id) => own.has(id), rule('competency_not_gap')),
            description,
            questions: z.array(question).min(2).max(3),
            liveTask,
          }),
        )
        .max(gaps.length),
    })
    .superRefine(({ gaps: answered }, ctx) => {
      const seen = new Set<string>();
      answered.forEach(({ competencyId, questions, liveTask: task }, i) => {
        if (seen.has(competencyId)) ctx.addIssue(issue(['gaps', i, 'competencyId'], 'gap_repeated'));
        seen.add(competencyId);
        const mine = own.get(competencyId);
        if (!mine) return;
        const cites = [
          ...questions.map((q, j) => ({ path: ['questions', j], citations: q.citations })),
          ...(task ? [{ path: ['liveTask'], citations: task.citations }] : []),
        ];
        for (const { path, citations } of cites)
          citations.forEach(({ sourceId }, k) => {
            if (listed.has(sourceId) && !mine.has(sourceId))
              ctx.addIssue(issue(['gaps', i, ...path, 'citations', k, 'sourceId'], 'citation_not_gap'));
          });
        const probe = questions[0]?.text ?? '';
        if (probes.has(competencyId) && !probe.startsWith(`${PROBE_START} `))
          ctx.addIssue(issue(['gaps', i, 'questions', 0, 'text'], 'probe_missing'));
        else if (probes.has(competencyId) && words(probe) > MAX_PROBE_WORDS)
          ctx.addIssue(issue(['gaps', i, 'questions', 0, 'text'], 'probe_too_long'));
      });
      if ([...own.keys()].some((id) => !seen.has(id))) ctx.addIssue(issue(['gaps'], 'gap_missing'));
    });
};

/** One gap as the guide lists it. `id` is a label of the caller's ("C1"), so no opaque id reaches the model. */
export type GuideGapInput = {
  id: string;
  name: string;
  /** What the competency means for this job: the approved rubric's "evidence expected" (from its domain pack). */
  meaning: string;
  levelNeeded: number;
  provenLevel: number;
  claimedLevel: number;
  /** The candidate chose "I cannot share this" for its evidence (AIV-P1-042): its first question is a probe. */
  cannotShare: boolean;
  /** The gap's sources by `Source.id`, with what each is; a `notes` source aims questions and is never cited. */
  sources: readonly { id: string; evidence: string; notes?: boolean | undefined }[];
};

/**
 * The whole request but its workspace and identifiers, so the assessment module and the eval runner send the same
 * thing. The job and the rubric are the workspace's own text; everything about the candidate goes in `sources`,
 * wrapped as untrusted and with the candidate's identifiers replaced (ADR-006 point 7).
 */
export const generateGuideRequest = (
  job: { title: string; domainPack: string | null },
  gaps: readonly GuideGapInput[],
  sources: readonly Source[],
) => {
  const label = (id: string) => sourceLabel(sources.findIndex((s) => s.id === id));
  const labels = (listed: GuideGapInput['sources']) => listed.map((s) => label(s.id));
  const cannotShare = gaps.filter((g) => g.cannotShare).map((g) => g.id);
  return {
    task: 'interviews.generateGuide' as const,
    promptVersion: GENERATE_GUIDE_VERSION,
    system: GENERATE_GUIDE_SYSTEM,
    prompt: [
      'Write the interview guide for the gaps below.',
      `Job: ${job.title}`,
      `Domain pack: ${job.domainPack ?? 'none'}`,
      'Gaps:',
      ...gaps.map((g) => {
        const cite = g.sources.filter((s) => !s.notes);
        const notes = g.sources.filter((s) => s.notes);
        return `- ${g.id}: ${g.name}. What it means for this job: ${g.meaning} Level the job needs: ${g.levelNeeded} of 5; shown by inspected work: ${g.provenLevel}; claimed: ${g.claimedLevel}. Cite only: ${cite.map((s) => `${label(s.id)} (${s.evidence})`).join(', ')}.${notes.length ? ` Notes to aim the questions, never cited: ${labels(notes).join(', ')} (the question they aim cites ${labels(cite).join(' or ')}).` : ''}`;
      }),
      ...(cannotShare.length
        ? [
            `Cannot share: ${cannotShare.join(', ')}. The first question of each is "${PROBE_START} the" and the name of the thing its cited line says they built, in 3 to 8 words, and nothing after it: no figure, team, method or "you built".`,
          ]
        : []),
      // Repeated after the gaps: live, gpt-main cited a gap's notes beside its evidence with the system prompt's rule alone.
      'Before you answer, check every citation of a question or live task: its sourceId is one listed under that gap\'s "Cite only", never a notes source.',
    ].join('\n'),
    schema: generateGuideSchema(
      gaps.map((g) => ({
        id: g.id,
        citable: labels(g.sources.filter((s) => !s.notes)),
        notes: labels(g.sources.filter((s) => s.notes)),
        cannotShare: g.cannotShare,
      })),
    ),
    sources,
  };
};
