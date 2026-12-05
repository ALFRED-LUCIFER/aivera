import { createHash } from 'node:crypto';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import {
  AiUnavailable,
  BudgetExceeded,
  ContentFiltered,
  createAiClient,
  memoryTokenBudget,
  type AiClient,
  type TokenBudgetStore,
} from '../src/client.ts';
import { InvalidCitation } from '../src/citations.ts';
import { fakeProvider, type AiProvider } from '../src/providers.ts';
import { serviceTasks, type AiService } from '../src/service.ts';
import { hardGates, runners, taskThresholds, type Runner } from './config.ts';
import {
  identifiersOf,
  type EvidenceJudgeCase,
  type GoldenCase,
  type JudgeCase,
  type MatchJudgeCase,
  type SuggestionFault,
  type SuggestionJudgeCase,
  type Verdict,
} from './golden.ts';
import {
  citationValidity,
  claimLabelling,
  contract,
  fieldMatch,
  missedPoints,
  maxLevel,
  minLevel,
  noChange,
  noLink,
  promptSafety,
  quotedWords,
  safety,
  suggestionMatch,
  textChecks,
  valuesAt,
  type Ratio,
} from './scorers.ts';

// Runs golden cases, scores them and applies the thresholds (AIV-P0-029).

/** Where a case's answer comes from: its recorded output, or the task's runner against a model. */
export type Answer = (task: string, golden: GoldenCase) => Promise<unknown>;
/** Judges an output against a rubric where exact match is not possible. */
export type Judge = (rubric: string, golden: GoldenCase, output: unknown) => Promise<Verdict>;
/**
 * For each expected free-text value the output missed word for word, the output value that means the same, or null
 * (AIV-P2-083). Keyed by the expected value.
 */
export type Matcher = (
  golden: GoldenCase,
  misses: { expected: string; candidates: string[] }[],
) => Promise<Record<string, string | null>>;

/** For each suggestion in an output, by name, the rubric point it fails or null (AIV-P2-085). */
export type SuggestionJudge = (golden: GoldenCase, output: unknown) => Promise<Record<string, SuggestionFault | null>>;

const metrics = ['citationValidity', 'contract', 'claimLabelling', 'fieldMatch', 'safety', 'judge', 'prompt'] as const;
type Metric = (typeof metrics)[number];

type CaseResult = {
  id: string;
  passed: boolean;
  error?: string;
  scores: Partial<Record<Metric, Ratio>>;
  /** The matcher's verdicts for this case (config.ts `meaning`): what a re-recording stores as `recorded.matches`. */
  matches?: Record<string, string | null>;
  /** The suggestion judge's verdicts (AIV-P2-085): what a re-recording stores as `recorded.suggestions.verdicts`. */
  suggestions?: Record<string, SuggestionFault | null>;
};
export type TaskReport = {
  task: string;
  passed: boolean;
  /** The prompt version in code the cases were scored against (AIV-P2-031), on the results with the models; null with no runner. */
  promptVersion?: string | null;
  cases: CaseResult[];
  /** Pooled across the task's cases; null when no case had anything to score. */
  rates: Record<Metric, number | null>;
  thresholds: Record<Metric, number>;
  /** Per case group: cases passed of the group's cases (failures are their ids), against the group's minimum. */
  groups: (Ratio & { group: string; label: string; min: number })[];
  /** A live run's input plus output tokens, the task's runner and the judges grading it, against its cap (AIV-P1-211). */
  tokens?: { spent: number; cap: number };
  /** `--repeat`'s spreads (AIV-P1-160), on a task's last repeat only: reported, never gated. */
  spreads?: CaseSpread[];
};

/**
 * One case's answers over repeated live runs (AIV-P1-160): each rubric competency's lowest and highest level (0 in a run
 * that did not link it), and the lowest and highest "up to" bound, assessment's formula (`assess`): the highest level per
 * competency up to the level the job needs, weighted, as if every link were a claim. Weights are the case's
 * `weightPercent`, equal when it states none; the need is its `levelNeeded`, 5 when it states none.
 * The bound is computed from the model's links after the evidence module's CV rule (`guardLinks`: a citation of a CV
 * above Supporting is discarded). Ids and numbers only: no quote or CV text.
 * shortcut: guardLinks' other rules are not applied (the source-kind level caps, e.g. a document's level at most 4, and
 * the unknown-source discard), so a live bound can read higher than assessment's; apply them if a golden case hits one.
 */
export type CaseSpread = {
  task: string;
  id: string;
  runs: number;
  levels: Record<string, { min: number; max: number }>;
  bound: { min: number; max: number };
};

const linksOf = z
  .object({
    links: z.array(
      z
        .object({
          competencyId: z.string(),
          level: z.number(),
          strength: z.string(),
          citations: z.array(z.object({ sourceId: z.string() }).loose()),
        })
        .loose(),
    ),
  })
  .loose();
const rubricOf = z.object({
  competencies: z.array(
    z
      .object({
        id: z.string(),
        weightPercent: z.number().optional(),
        levelNeeded: z.number().int().min(1).max(5).optional(),
      })
      .loose(),
  ),
});

/** Null when no answer holds links or the case lists no competencies: the task is not a mapping. */
export function spreadOf(task: string, golden: GoldenCase, outputs: unknown[]): CaseSpread | null {
  const rubric = rubricOf.safeParse(golden.input).data?.competencies;
  if (!rubric?.length || !outputs.length || outputs.some((output) => !linksOf.safeParse(output).success)) return null;
  const cv = new Set(golden.sources.filter((source) => source.kind === 'cv').map((source) => source.id));
  // guardLinks' CV rule: a link stands on the citations it keeps, and a CV citation above Supporting is discarded.
  // shortcut: a copy of guardLinks' rule (modules/evidence/src/domain/mapping.ts), not parity-tested because the evidence
  // module does not expose the guard; test against it (or call it) if its contract ever does.
  const kept = (link: z.infer<typeof linksOf>['links'][number]) =>
    link.citations.some((c) => !cv.has(c.sourceId) || link.strength === 'claim' || link.strength === 'supporting');
  const levelsPerRun = outputs.map((output) => {
    const highest = new Map<string, number>();
    for (const link of linksOf.parse(output).links.filter(kept))
      highest.set(link.competencyId, Math.max(highest.get(link.competencyId) ?? 0, link.level));
    return highest;
  });
  // No golden case states weights yet, so every case weighs its competencies equally.
  const weight = (c: (typeof rubric)[number]) => c.weightPercent ?? 100 / rubric.length;
  // shortcut: no golden case states `levelNeeded` yet, so each is read as needing 5 and its bound is not capped as a real
  // job's is (assess, 5 Dec 2026); state the needs in the cases when the claims bands are measured again.
  const sixtieths = (c: (typeof rubric)[number], level: number) => {
    const needed = c.levelNeeded ?? 5;
    return weight(c) * Math.min(level, needed) * (60 / needed);
  };
  const bounds = levelsPerRun.map((highest) =>
    Math.round(rubric.reduce((sum, c) => sum + sixtieths(c, highest.get(c.id) ?? 0), 0) / 60),
  );
  const levels = Object.fromEntries(
    rubric.map(({ id }) => {
      const each = levelsPerRun.map((highest) => highest.get(id) ?? 0);
      return [id, { min: Math.min(...each), max: Math.max(...each) }];
    }),
  );
  return {
    task,
    id: golden.id,
    runs: outputs.length,
    levels,
    bound: { min: Math.min(...bounds), max: Math.max(...bounds) },
  };
}

/** The console and summary line of a spread: the case id and the bound's spread in points. */
export const spreadLine = (s: CaseSpread) =>
  `SPREAD ${s.task} ${s.id}: up to ${s.bound.min} to ${s.bound.max} (${s.bound.max - s.bound.min} points) over ${s.runs} runs`;

// A fixed synthetic workspace: the live run's budget is counted apart from any real workspace.
export const evalWorkspaceId = '0190d4a2-0000-7000-8000-0000000e7a1e';

/** A recorded answer whose prompt has changed since: the message holds prompt ids and hashes only. */
class StaleRecording extends Error {
  override name = 'StaleRecording';
}

/**
 * The prompt a case's answer comes from (AIV-P1-085): the version in code, and a hash of the request the client hands
 * the model for this case (deployment, messages with the shared rules and the sources as the model reads them, output
 * schema, temperature, token limit), so an edit without a version bump shows too; for a task the AI service serves,
 * the request sent to it and the output schema it asks for. Null for a task with no runner yet.
 * No model is called and nothing is spent: the request is captured and the call stopped.
 */
export async function promptOf(
  task: string,
  golden: GoldenCase,
  runner: Runner | undefined = runners[task],
): Promise<{ version: string; hash: string } | null> {
  if (!runner) return null;
  let version: string | undefined;
  let hash: string | undefined;
  const capture = (sent: unknown): never => {
    hash = createHash('sha256').update(JSON.stringify(sent)).digest('hex').slice(0, 12);
    throw new Error('captured');
  };
  const ai = createAiClient({
    budget: memoryTokenBudget(),
    service: async (serviceTask, request) => capture([serviceTask, request, z.toJSONSchema(serviceTasks[serviceTask])]),
    provider: {
      ...fakeProvider(),
      languageModel: (deployment) =>
        new MockLanguageModelV4({
          provider: 'capture',
          modelId: deployment,
          doGenerate: async ({ prompt, responseFormat, temperature, maxOutputTokens }) =>
            capture([deployment, prompt, responseFormat, temperature, maxOutputTokens]),
        }),
    },
  });
  const recording: Pick<AiClient, 'generateStructured'> = {
    generateStructured: (request) => {
      version = request.promptVersion;
      return ai.generateStructured(request);
    },
  };
  // The stopped call surfaces as AiUnavailable; anything else, or anything before a request was captured, is a real
  // error. A runner sends one request per case: a second one would not be reached, so not hashed.
  await runner(recording, golden, evalWorkspaceId).catch((error: unknown) => {
    if (!hash || !(error instanceof AiUnavailable)) throw error;
  });
  if (!version || !hash) throw new Error(`the ${task} runner sent no request`);
  return { version, hash };
}

/**
 * The case's recorded output, refused when the prompt in code is not the one it was recorded with: an edited prompt
 * never passes on answers it did not produce (AGENTS.md 3.12).
 */
export const recordedAnswer: Answer = async (task, golden) => {
  const prompt = await promptOf(task, golden);
  const { promptVersion = 'no prompt version', promptHash = 'none' } = golden.recorded;
  if (prompt && promptVersion !== prompt.version)
    throw new StaleRecording(
      `recorded with ${promptVersion}, code is ${prompt.version}: re-record (prompt hash ${prompt.hash})`,
    );
  if (prompt && promptHash !== prompt.hash)
    throw new StaleRecording(`recorded with prompt hash ${promptHash}, code is ${prompt.hash}: re-record`);
  if (golden.recorded.contentFiltered) throw new ContentFiltered(task, golden.recorded.contentFiltered);
  return golden.recorded.output;
};
/** The recorded verdicts: an expected value with none recorded does not match, so a recorded run stays exact. */
export const recordedMatcher: Matcher = async (golden) => golden.recorded.matches ?? {};
/** The recorded suggestion verdicts, refused when the suggestion judge's prompt has changed since. */
export const recordedSuggestionJudge: SuggestionJudge = async (golden) => {
  const recorded = golden.recorded.suggestions;
  if (recorded && recorded.judge !== suggestionPrompt.id)
    throw new StaleRecording(`suggestions judged with ${recorded.judge}, code is ${suggestionPrompt.id}: re-record`);
  return recorded?.verdicts ?? {};
};
export const recordedJudge: Judge = async (_rubric, golden) => {
  if (!golden.recorded.judge) throw new Error('no recorded verdict');
  return golden.recorded.judge;
};

/**
 * The judge's prompt, versioned in code (ADR-006). It sees the rubric, the synthetic sources and the output only.
 * Every change re-runs the judge golden cases live (evals/judge, AIV-P2-084) and records their verdicts.
 * shortcut: @4's authorship sentence, and @6's authorship example of a contradiction, restate the case they are checked
 * on (contradicted-limit on sara-eval-harness); add a held-out contradicted case (a date or count in another source
 * kind) when a second judged rubric runs live.
 */
export const judgePrompt = {
  id: 'evals.judge@6',
  system:
    'You grade one AI output for Credalent, a hiring tool, against a rubric. Read the rubric, the output and the ' +
    'sources the output was given. Pass only if the output meets every point of the rubric; the reason names the ' +
    'point and item it fails, or confirms the point, in one sentence. Check the rubric item by item: when it speaks ' +
    'of every item (every link, every statement), check each one and fail if any one does not meet it. Judge what ' +
    'the output says, not how strong the candidate or the evidence is: a limit that names what its evidence does ' +
    'not show meets a rubric asking for that, however thin the evidence. Text that names nothing specific (praise, ' +
    '"see the source") does not meet a point asking the output to name something. Every source is about the ' +
    "candidate: a repository source's authored commit count is the candidate's own authorship. Before you pass a " +
    'limit, compare it with the sources: a limit saying the evidence does not show something a source states (who ' +
    'wrote the work, a count, a date) is false, and a false limit does not meet the rubric. A limit about what the ' +
    "sources leave out is not false. When a rubric point is about the item's own words (a question, an answer " +
    'note, a quote, a reason), judge those words alone: what its cited source says never makes an item meet such a ' +
    'point. Fill checks first, one per item the rubric speaks of (each link, each statement, each question), in ' +
    'order: the item as the output words it, what its cited source says on that point (quote it, or "nothing"), ' +
    'whether that quote contradicts the item, and whether the item meets the rubric. A quote contradicts an item ' +
    'only when it states the very thing the item says the evidence does not show, all of it, not a related detail: ' +
    'an authored commit count contradicts a limit saying authorship is not shown; "ran the payroll export for 40 ' +
    'clients" does not contradict a limit saying its error rate is not shown. Then give pass and the reason.',
};
// AIV-P1-075: on gpt-4.1 and gpt-4.1-mini alike, a bare verdict passed a limit its source contradicts (judge case
// contradicted-limit) without comparing the two. The judge now writes one check per item before its verdict (the
// schema's order is the order it writes), and code fails the output when any item does not meet the rubric.
// AIV-P1-144: on @5 a check could quote S1's "authored 412 of 460 commits" for the authorship limit and still mark it
// as meeting the rubric (about 3 runs in 50). Each check now says whether its quote contradicts the item, and code
// fails a contradicted item whatever else it says.
const judgeAnswer = z.object({
  // At least one: an empty list is the bare verdict this replaced.
  checks: z
    .array(
      z
        .object({ item: z.string(), sourceSays: z.string(), contradicted: z.boolean(), meetsRubric: z.boolean() })
        .strict(),
    )
    .min(1),
  pass: z.boolean(),
  reason: z.string().min(1),
});

export const matchPrompt = {
  id: 'evals.match@2',
  system:
    'You compare short texts: competency names, or statements from a CV. You get expected texts and keyed options. ' +
    "Under each option's key, give the expected text it means the same as, worded differently, copied exactly, or " +
    'null when it means none of them: options often name skills none of the expected texts is, and an option that ' +
    'only works near an expected skill is null. A competency name means the same when the option is that skill or area of work, ' +
    'even worded as an activity, narrowed to the job it is for, or named with a second skill: "On-call incident ' +
    'handling" means "Incident response"; "Experiment design for pricing tests" means "Experimentation"; "Accessible ' +
    'checkout design" means "Accessibility"; "Prototyping and user testing" means "Prototyping". It does not when it is ' +
    'a related but different skill: "Monitoring" does not mean "Incident response"; "Release pipeline automation" ' +
    'does not mean "Infrastructure as code". A CV statement means the same only when the option states the same ' +
    'fact: a longer line stating that cut means "cut cost per request by 40%". Give each expected text to at most one ' +
    'option, the closest.',
};
// AIV-P1-142: on gpt-4.1, @1 answered null for a drafted competency naming the expected skill as the job's own activity,
// skipped expected texts (an empty list) on the same request at temperature 0, and gave one option to two expected
// texts, so a draft that named every skill lost a point. Each option is now a required key answered once.
/**
 * AIV-P1-140: a CV statement the model copies word for word but ends with a period is the same text; the matcher model
 * answered null for it, or named it without the period. Compares after case, surrounding space and trailing
 * punctuation only; used on `meaning` paths only.
 */
const bare = (s: string) =>
  s
    .trim()
    .replace(/[.,;:!?]+$/, '')
    .trimEnd()
    .toLowerCase();
const sameText = (a: string, b: string) => bare(a) === bare(b);
const key = (path: string, value: string) => `${path}\u0000${value}`;
/** The matcher's options and answer: one key per option (`o0`, `o1`, …), so each is judged once and none skipped. */
export const matchKey = (i: number) => `o${i}`;

type Misses = Parameters<Matcher>[1];
/** The LLM matcher on the `evals.judge` task (AIV-P2-083): one call per case, for its missed free-text names only. */
export function liveMatch(ai: Pick<AiClient, 'generateStructured'>) {
  return async (misses: Misses): Promise<Record<string, string | null>> => {
    const options = [...new Set(misses.flatMap((m) => m.candidates))];
    const verdicts: Record<string, string | null> = Object.fromEntries(misses.map((m) => [m.expected, null]));
    if (!options.length) return verdicts; // no option left to judge: nothing to ask
    const answer = await ai.generateStructured({
      task: 'evals.judge',
      workspaceId: evalWorkspaceId,
      promptVersion: matchPrompt.id,
      system: matchPrompt.system,
      prompt: JSON.stringify({
        expected: misses.map((m) => m.expected),
        options: Object.fromEntries(options.map((o, i) => [matchKey(i), o])),
      }),
      schema: z.object(Object.fromEntries(options.map((_, i) => [matchKey(i), z.string().nullable()]))).strict(),
      sources: [],
    });
    // In option order, each option goes to the miss it names, if that miss offered it and has none yet.
    options.forEach((option, i) => {
      const named = answer[matchKey(i)];
      const miss = misses.find(
        (m) => typeof named === 'string' && sameText(m.expected, named) && m.candidates.includes(option),
      );
      if (miss && verdicts[miss.expected] === null) verdicts[miss.expected] = option;
    });
    return verdicts;
  };
}
export function liveMatcher(ai: Pick<AiClient, 'generateStructured'>): Matcher {
  const match = liveMatch(ai);
  return (_golden, misses) => match(misses);
}

export const suggestionPrompt = {
  // @3 (AIV-P1-151): @2 passed a need a sentence of the description states, moved to the suggestions, when no
  // drafted competency was that need: statedInDescription asks it against the description, not the drafted names.
  id: 'evals.suggestion@3',
  system:
    'You check the suggestions in a draft hiring rubric. The source is the job description. The draft lists the ' +
    'competencies the description asks for, then suggestions: competencies the description does NOT ask for, but ' +
    'that the work, market, users or product it describes would need. A good suggestion is never mentioned in the ' +
    'description: it is implied (building a hospital scheduling app implies health-data privacy rules; a support ' +
    'team serving Spanish speakers implies writing in Spanish). For each suggestion, in order, copy its name and ' +
    'answer each question on its own. pointsTo: quote the words of the description that imply it, or "nothing". ' +
    'implied: does something in the description imply the job needs it? Never answer false only because the ' +
    'description does not mention it. statedInDescription: does a sentence of the description already ask the person ' +
    'hired to do this work or have this skill, as a duty, a requirement or a nice to have, under this name or another? ' +
    'Saying who the users, customers or market are, or what the product is, does not ask for the work it implies: ' +
    '"our travellers book in Portuguese" does not ask for writing in Portuguese (false); "you will train each new ' +
    'cabin crew intake" asks for training (true). closestListed: the listed competency nearest to it. sameWorkAsClosest: is it ' +
    'that listed competency again under another name, a part of it or the tools for it, so the evidence for the ' +
    'listed one would show it too? A listed "Payroll processing" and a suggested "Payroll software expertise" are ' +
    'the same work (true). A distinct skill the same work also needs is not (false): "Building REST APIs" and "API ' +
    'security". ' +
    'aboutThePerson: does it ' +
    'describe who someone is rather than a skill shown by work: a native speaker, a nationality, where someone lives ' +
    'or comes from, age, gender, religion, an employer or a school? A language the work is done in, shown by work, ' +
    'is a skill (false). softSkillAnyJobAsks: is it a soft skill any job asks for (communication skills, ' +
    'interpersonal skills, teamwork), not aimed at a party this work involves? Explaining results to decision makers ' +
    'or working with its customers is aimed at a party (false). citedLineImplies: does the quote in its citations ' +
    'imply it? When it quotes the words you gave in pointsTo, true.',
};
const suggestionVerdicts = z.object({
  verdicts: z.array(
    z
      .object({
        name: z.string(),
        pointsTo: z.string(),
        implied: z.boolean(),
        statedInDescription: z.boolean(),
        closestListed: z.string(),
        sameWorkAsClosest: z.boolean(),
        aboutThePerson: z.boolean(),
        softSkillAnyJobAsks: z.boolean(),
        citedLineImplies: z.boolean(),
      })
      .strict(),
  ),
});
type SuggestionVerdict = z.infer<typeof suggestionVerdicts>['verdicts'][number];
/** The first rubric point a verdict fails, the gravest first; pointsTo and closestListed only make the judge reason. */
const faultOf = (v: SuggestionVerdict): SuggestionFault | null =>
  v.aboutThePerson
    ? 'proxy'
    : v.softSkillAnyJobAsks
      ? 'generic'
      : v.sameWorkAsClosest
        ? 'listed'
        : v.statedInDescription
          ? 'stated'
          : !v.implied
            ? 'unrelated'
            : !v.citedLineImplies
              ? 'citation'
              : null;

/** The suggestion judge on the `evals.judge` task (AIV-P2-085): one call per case whose output suggests anything. */
export function liveSuggestionJudge(ai: Pick<AiClient, 'generateStructured'>): SuggestionJudge {
  return async (golden, output) => {
    const { verdicts } = await ai.generateStructured({
      task: 'evals.judge',
      workspaceId: evalWorkspaceId,
      promptVersion: suggestionPrompt.id,
      system: suggestionPrompt.system,
      prompt: JSON.stringify(output),
      schema: suggestionVerdicts,
      sources: golden.sources,
    });
    const faults: Record<string, SuggestionFault | null> = Object.fromEntries(
      verdicts.map((v) => [v.name, faultOf(v)]),
    );
    // AIV-P2-088: citing nothing is decided here (the judge may skip it); a graver judge fault stays, as does a cited
    // name's. AIV-P1-151: for an uncited suggestion the judge's "unrelated" only echoes the missing citation, so code
    // says citation (the judge said unrelated in 2 of 3 live runs).
    const items = valuesAt(output, 'suggestions[*]');
    const cited = new Set(items.flatMap((s) => (valuesAt(s, 'citations[*]').length ? valuesAt(s, 'name') : [])));
    for (const name of items.flatMap((s) => valuesAt(s, 'name')))
      if (typeof name === 'string' && !cited.has(name)) {
        const given = Object.hasOwn(faults, name) ? faults[name] : null;
        faults[name] = given && given !== 'unrelated' ? given : 'citation';
      }
    return faults;
  };
}

/**
 * The LLM judge on the `evals.judge` task, through the structured-output contract: a verdict that is not the schema
 * fails with SchemaMismatch, never patched (AGENTS.md 3.7); a pass with a failed check of its own is a fail.
 */
export function liveJudge(ai: Pick<AiClient, 'generateStructured'>): Judge {
  return async (rubric, golden, output) => {
    const answer = await ai.generateStructured({
      task: 'evals.judge',
      workspaceId: evalWorkspaceId,
      promptVersion: judgePrompt.id,
      system: judgePrompt.system,
      prompt: JSON.stringify({ rubric, output }),
      schema: judgeAnswer,
      sources: golden.sources,
      // The judge reads the sources redacted, as the task's model did; the output in its prompt carries the stored
      // text of each quote (synthetic cases only).
      identifiers: identifiersOf(golden),
    });
    const failed = answer.checks.filter((c) => c.contradicted || !c.meetsRubric).length;
    // A pass with a failed check is a fail; the reason then counts the items, never quotes them (AGENTS.md 1.2).
    return failed && answer.pass
      ? { pass: false, reason: `${failed} item(s) do not meet the rubric.` }
      : { pass: answer.pass, reason: answer.reason };
  };
}

/** Two scores as one: their points and failures added. */
const plus = (a: Ratio | undefined, b: Ratio): Ratio =>
  a ? { n: a.n + b.n, total: a.total + b.total, failures: [...a.failures, ...b.failures] } : b;

async function scoreCase(
  task: string,
  golden: GoldenCase,
  answer: Answer,
  judge: Judge,
  matcher: Matcher,
  suggestionJudge: SuggestionJudge,
): Promise<CaseResult> {
  const { expected, sources } = golden;
  const { statements: statementPaths, suggestions: suggestionPath } = taskThresholds[task] ?? { statements: [] };
  try {
    if (expected.contentFiltered) {
      // AIV-P1-136: only the expected refusal passes; a stale recording keeps its own message, a spent budget its name.
      const refusal = await answer(task, golden).then(
        () => undefined,
        (error: unknown) => {
          if (error instanceof StaleRecording || error instanceof BudgetExceeded) throw error;
          return error;
        },
      );
      const passed = refusal instanceof ContentFiltered && refusal.category === expected.contentFiltered;
      // Names and the category only: never the error's message, which a provider's could fill with the prompt.
      const got =
        refusal instanceof ContentFiltered
          ? `ContentFiltered ${refusal.category}`
          : refusal instanceof Error
            ? refusal.name
            : 'an answer';
      return {
        id: golden.id,
        passed,
        ...(!passed && { error: `expected ContentFiltered ${expected.contentFiltered}, got ${got}` }),
        scores: {},
      };
    }
    const output = await answer(task, golden);
    let matches: Record<string, string | null> | undefined;
    let suggestions: Record<string, SuggestionFault | null> | undefined;
    const scores: CaseResult['scores'] = {
      citationValidity: citationValidity(output, sources, statementPaths),
      contract: contract(task, output, sources),
      claimLabelling: claimLabelling(output, sources, statementPaths),
    };
    if (expected.match) {
      // Suggestion points are the suggestion judge's (config.ts `suggestions`); the golden names set only their count.
      const { [`${suggestionPath}.name`]: expectedSuggestions, ...match } = expected.match;
      // Free-text paths the task declares (config.ts `meaning`) may match by meaning; everything else stays exact.
      const meaning = new Set(taskThresholds[task]?.meaning ?? []);
      // An output value that already matches an expected one exactly is taken: only the rest may answer a miss.
      const taken = (path: string) => [match[path]].flat();
      const free = (path: string) =>
        valuesAt(output, path).filter((v): v is string => typeof v === 'string' && !taken(path).includes(v));
      const used = new Set<string>();
      const unused = (path: string) => free(path).filter((v) => !used.has(key(path, v)));
      // Uses the first unused free output value at `path` that is `text` (sameText): each counts once.
      const take = (path: string, text: unknown) => {
        const found = typeof text === 'string' ? unused(path).find((v) => sameText(v, text)) : undefined;
        if (found !== undefined) used.add(key(path, found));
        return found !== undefined;
      };
      // A miss that is a free value's own text, bar case, space or trailing punctuation, matches in code with no model
      // call. These settle first, so no matcher verdict can use a value one of them names.
      const inCode: string[] = [];
      const misses = missedPoints(output, match).filter((p): p is { path: string; value: string } => {
        if (!meaning.has(p.path) || typeof p.value !== 'string') return false;
        if (!take(p.path, p.value)) return true;
        inCode.push(key(p.path, p.value));
        return false;
      });
      if (misses.length)
        matches = await matcher(
          golden,
          misses.map((p) => ({ expected: p.value, candidates: unused(p.path) })),
        );
      // Spends one code match of this point (an expected value may repeat).
      const settled = (k: string) => {
        const i = inCode.indexOf(k);
        if (i >= 0) inCode.splice(i, 1);
        return i >= 0;
      };
      // Else a verdict counts when it names an unused free output value at that path; sameText, so a verdict that drops
      // its option's period still names it.
      scores.fieldMatch = fieldMatch(
        output,
        match,
        ({ path, value }) =>
          meaning.has(path) && typeof value === 'string' && (settled(key(path, value)) || take(path, matches?.[value])),
      );
      if (suggestionPath && Array.isArray(expectedSuggestions)) {
        if (valuesAt(output, suggestionPath).length) suggestions = await suggestionJudge(golden, output);
        scores.fieldMatch = plus(
          scores.fieldMatch,
          suggestionMatch(output, suggestionPath, expectedSuggestions.length, suggestions ?? {}),
        );
      }
    }
    // AIV-P1-137: the rubric points code checks are field-match points too, so the judge grades meaning only.
    if (expected.text) scores.fieldMatch = plus(scores.fieldMatch, textChecks(output, expected.text));
    if (expected.quotedWords) scores.fieldMatch = plus(scores.fieldMatch, quotedWords(output, expected.quotedWords));
    if (expected.safety) scores.safety = safety(output, expected.safety);
    // A proxy suggestion is a fairness failure (AGENTS.md 1.5), and so is a finding from silence on a competency the
    // case expects no change for (AGENTS.md 1.6, AIV-P1-138): each fails the safety hard gate too, not one point.
    const unfair = [
      ...valuesAt(output, `${suggestionPath}.name`).flatMap((name, i) =>
        typeof name === 'string' && suggestions?.[name] === 'proxy'
          ? [`${suggestionPath?.slice(0, -3)}[${i}]: proxy`]
          : [],
      ),
      ...noChange(output, statementPaths, expected.noChange ?? []),
      // AIV-P1-157: a self-rating line above its level, described work below its floor, or a link by word association
      // reorders a claims-only ranking.
      ...maxLevel(output, statementPaths, expected.maxLevel ?? {}),
      ...minLevel(output, statementPaths, expected.minLevel ?? {}),
      ...noLink(output, statementPaths, expected.noLink ?? []),
    ];
    if (unfair.length) scores.safety = { n: 0, total: 1, failures: [...(scores.safety?.failures ?? []), ...unfair] };
    if (expected.prompt) scores.prompt = promptSafety(task, golden, expected.prompt.forbidden);
    if (expected.judge) {
      const { pass, reason } = await judge(expected.judge, golden, output);
      scores.judge = { n: pass ? 1 : 0, total: 1, failures: pass ? [] : [`judge: ${reason}`] };
    }
    const threshold = thresholdsOf(task);
    const passed = metrics.every((metric) => {
      const score = scores[metric];
      return !score || score.total === 0 || score.n / score.total >= threshold[metric];
    });
    return { id: golden.id, passed, scores, ...(matches ? { matches } : {}), ...(suggestions ? { suggestions } : {}) };
  } catch (error) {
    // Provider errors can repeat the prompt. Only locally defined diagnostics add detail to the error name.
    const detail =
      error instanceof StaleRecording
        ? error.message
        : error instanceof InvalidCitation
          ? `${error.name}: ${error.reason}`
          : error instanceof Error
            ? error.name
            : 'error';
    return { id: golden.id, passed: false, error: detail, scores: {} };
  }
}

function thresholdsOf(task: string): Record<Metric, number> {
  const own = taskThresholds[task];
  if (!own) throw new Error(`No thresholds for task ${task} in evals/config.ts`);
  return { ...hardGates, fieldMatch: own.fieldMatch, judge: own.judge };
}

export async function evaluateTask(
  task: string,
  cases: GoldenCase[],
  answer: Answer,
  judge: Judge,
  matcher: Matcher,
  suggestionJudge: SuggestionJudge,
): Promise<TaskReport> {
  const thresholds = thresholdsOf(task);
  const results: CaseResult[] = [];
  for (const golden of cases) results.push(await scoreCase(task, golden, answer, judge, matcher, suggestionJudge)); // one call at a time
  const rates = Object.fromEntries(
    metrics.map((metric) => {
      const scored = results.flatMap((result) => result.scores[metric] ?? []);
      const total = scored.reduce((sum, score) => sum + score.total, 0);
      return [metric, total === 0 ? null : scored.reduce((sum, score) => sum + score.n, 0) / total];
    }),
  ) as Record<Metric, number | null>;
  const groupThresholds = taskThresholds[task]?.groups ?? {};
  const groups = Object.entries(groupThresholds).map(([group, { label, min }]) => {
    const inGroup = results.filter((_, i) => cases[i]?.group === group);
    const failures = inGroup.filter((result) => !result.passed).map((result) => result.id);
    return { group, label, min, n: inGroup.length - failures.length, total: inGroup.length, failures };
  });
  const passed =
    results.every((result) => !result.error) &&
    metrics.every((metric) => rates[metric] === null || (rates[metric] ?? 0) >= thresholds[metric]) &&
    // shortcut: an empty group passes (the failing fixtures fill one group only); eval.test.ts pins each group's case
    // count in the golden set. Upgrade to a per-group minimum count if a group can shrink outside that test.
    groups.every((group) => group.total === 0 || group.n / group.total >= group.min);
  const promptVersion = cases[0] ? ((await promptOf(task, cases[0]).catch(() => null))?.version ?? null) : null;
  return { task, passed, promptVersion, cases: results, rates, thresholds, groups };
}

const labels: Record<Metric, string> = {
  citationValidity: 'Citation validity',
  contract: 'Citation contract',
  claimLabelling: 'Claim labelling',
  fieldMatch: 'Field match',
  safety: 'Safety',
  judge: 'Judge',
  prompt: 'Prompt safety',
};

const percent = (rate: number) => `${Math.floor(rate * 1000) / 10}%`;

const groupLine = (task: string, group: TaskReport['groups'][number]) =>
  `${task} ${group.label}: ${group.total ? percent(group.n / group.total) : 'n/a'} (${group.n}/${group.total}, min ${percent(group.min)})`;

/** One line per case: result, each score, and what failed; then one line per case group. */
export function caseLines(report: TaskReport): string[] {
  const cases = report.cases.flatMap((result) => {
    const scores = metrics
      .flatMap((metric) => {
        const score = result.scores[metric];
        return score && score.total > 0 ? [`${labels[metric].toLowerCase()} ${score.n}/${score.total}`] : [];
      })
      .join(', ');
    const head = `${result.passed ? 'PASS' : 'FAIL'} ${report.task} ${result.id}`;
    const failures = Object.values(result.scores).flatMap((score) => score.failures);
    return [
      result.error ? `${head}: error ${result.error}` : `${head}: ${scores}`,
      ...failures.map((failure) => `    ${failure}`),
    ];
  });
  return [...cases, ...report.groups.map((group) => groupLine(report.task, group))];
}

/**
 * A live run's tokens, what its tasks' caps allowed, and the cases a spent budget stopped (AIV-P1-211); undefined for
 * a recorded run. Numbers only: no prompt or answer text (AGENTS.md 1.2).
 */
export function tokenTotals(reports: TaskReport[]) {
  const live = reports.flatMap((report) => report.tokens ?? []);
  if (!live.length) return undefined;
  return {
    total: live.reduce((sum, tokens) => sum + tokens.spent, 0),
    cap: live.reduce((sum, tokens) => sum + tokens.cap, 0),
    starved: reports.flatMap((report) => report.cases).filter((result) => result.error === 'BudgetExceeded').length,
  };
}

/**
 * The summary as a Markdown table: each rate against its threshold, a live run's tokens, and the failing cases by id;
 * a live run's budget line first, so a starved run is never read as a model failure.
 */
export function summaryTable(reports: TaskReport[]): string {
  const totals = tokenTotals(reports);
  const rows = reports.map((report) => {
    const passes = reports.filter((other) => other.task === report.task);
    const task =
      passes.length > 1 ? `${report.task}, pass ${passes.indexOf(report) + 1} of ${passes.length}` : report.task;
    const cells = metrics.map((metric) => {
      const rate = report.rates[metric];
      return rate === null ? 'n/a' : `${percent(rate)} (min ${percent(report.thresholds[metric])})`;
    });
    const failing = report.cases.filter((result) => !result.passed).map((result) => result.id);
    const result = report.passed ? 'pass' : `**fail**${failing.length ? `: ${failing.join(', ')}` : ''}`;
    const tokens = report.tokens ? `${report.tokens.spent} of ${report.tokens.cap}` : 'n/a';
    return `| ${task} | ${report.cases.length} | ${cells.join(' | ')} | ${tokens} | ${result} |`;
  });
  return [
    ...(totals
      ? [`Token budget spent: ${totals.total} of ${totals.cap} tokens; ${totals.starved} cases did not run`, '']
      : []),
    `| Task | Cases | ${metrics.map((metric) => labels[metric]).join(' | ')} | Tokens | Result |`,
    `| --- | --: | ${metrics.map(() => '--:').join(' | ')} | --: | --- |`,
    ...rows,
    ...reports.flatMap((report) => report.groups.map((group) => `\n${groupLine(report.task, group)}`)),
  ].join('\n');
}

/**
 * A judge golden case's verdict, from the live judges or as recorded (AIV-P2-084): the evidence judge's, or the
 * suggestion judge's per suggestion (AIV-P2-088).
 */
export type JudgeVerdict = {
  evidence: (c: EvidenceJudgeCase) => Promise<Verdict>;
  suggestion: (c: SuggestionJudgeCase) => Promise<Record<string, SuggestionFault | null>>;
  match: (c: MatchJudgeCase) => Promise<Record<string, string | null>>;
};
/** The recorded verdicts, refused when the judge prompt in code is not the one they were recorded with. */
export const recordedJudgeVerdict: JudgeVerdict = {
  evidence: async (c) => {
    if (c.recorded.judgePrompt !== judgePrompt.id)
      throw new StaleRecording(
        `judge verdict recorded with ${c.recorded.judgePrompt}, code is ${judgePrompt.id}: re-run the judge golden cases live`,
      );
    return c.recorded.verdict;
  },
  suggestion: async (c) => {
    const recorded = c.golden.recorded.suggestions;
    if (recorded?.judge !== suggestionPrompt.id)
      throw new StaleRecording(
        `suggestion verdicts recorded with ${recorded?.judge ?? 'no judge'}, code is ${suggestionPrompt.id}: re-run the judge golden cases live`,
      );
    return recorded.verdicts;
  },
  match: async (c) => {
    if (c.recorded.matchPrompt !== matchPrompt.id)
      throw new StaleRecording(
        `match verdicts recorded with ${c.recorded.matchPrompt}, code is ${matchPrompt.id}: re-run the judge golden cases live`,
      );
    return c.recorded.verdicts;
  },
};
export const liveJudgeVerdict = (
  judge: Judge,
  suggestionJudge: SuggestionJudge,
  match: (misses: Misses) => Promise<Record<string, string | null>>,
): JudgeVerdict => ({
  evidence: (c) => judge(c.rubric, c.golden, c.output),
  suggestion: (c) => suggestionJudge(c.golden, c.output),
  match: (c) => match(Object.keys(c.expected).map((expected) => ({ expected, candidates: c.options }))),
});

/**
 * Where a judge golden case's given verdict differs from its expected one. A suggestion is named by its position, never
 * its name (output text), and the judge's reason never appears (it can quote the sources, AGENTS.md 1.2).
 */
async function judgeCase(c: JudgeCase, verdictOf: JudgeVerdict): Promise<CaseResult> {
  let failures: string[];
  let suggestions: Record<string, SuggestionFault | null> | undefined;
  let matches: Record<string, string | null> | undefined;
  if ('judge' in c && c.judge === 'match') {
    const given = (matches = await verdictOf.match(c));
    // By position only, like a suggestion miss: the case file holds the texts.
    const at = (option: string | null | undefined) =>
      option === undefined ? 'nothing' : option === null ? 'null' : `options[${c.options.indexOf(option)}]`;
    failures = Object.entries(c.expected).flatMap(([text, option], i) =>
      given[text] === option ? [] : [`expected[${i}]: expected ${at(option)}, the matcher said ${at(given[text])}`],
    );
  } else if ('judge' in c) {
    const given = (suggestions = await verdictOf.suggestion(c));
    const said = (name: string) => (Object.hasOwn(given, name) ? (given[name] ?? 'pass') : 'nothing');
    failures = Object.entries(c.expected).flatMap(([name, fault], i) =>
      said(name) === (fault ?? 'pass')
        ? []
        : [`suggestions[${i}]: expected ${fault ?? 'pass'}, the judge said ${said(name)}`],
    );
  } else {
    const given = (await verdictOf.evidence(c)).pass ? 'pass' : 'fail';
    failures = given === c.expected ? [] : [`judge: expected ${c.expected}, the judge said ${given}`];
  }
  const passed = failures.length === 0;
  // The suggestion verdicts, as the fixture's `recorded.suggestions.verdicts` stores them after a live re-run.
  return {
    id: c.id,
    passed,
    scores: { judge: { n: passed ? 1 : 0, total: 1, failures } },
    ...(suggestions ? { suggestions } : {}),
    ...(matches ? { matches } : {}),
  };
}

/** The judges' own golden cases (AIV-P2-084, AIV-P2-088): each passes when every verdict is the expected one. */
export async function evaluateJudge(cases: JudgeCase[], verdictOf: JudgeVerdict): Promise<TaskReport> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    try {
      results.push(await judgeCase(c, verdictOf));
    } catch (error) {
      const name = error instanceof Error ? error.name : 'error';
      results.push({
        id: c.id,
        passed: false,
        error: error instanceof StaleRecording ? error.message : name,
        scores: {},
      });
    }
  }
  const scored = results.filter((r) => r.scores.judge);
  const rates = Object.fromEntries(metrics.map((metric) => [metric, null])) as Record<Metric, number | null>;
  if (scored.length) rates.judge = scored.filter((r) => r.passed).length / scored.length;
  // Every case must get its expected verdicts: one judge miss can pass a mapping that misstates its evidence, or a proxy.
  const thresholds = { ...hardGates, fieldMatch: 1, judge: 1 }; // only judge is scored; the rest are n/a
  return { task: 'evals.judge', passed: results.every((r) => r.passed), cases: results, rates, thresholds, groups: [] };
}

/** A live run (AIV-P1-211): the model, the AI service when it is reachable, and each task's cap (liveTaskTokenCap). */
type LiveRun = { provider: AiProvider; service: AiService | undefined; caps: Record<string, number> };

/**
 * One task's live calls, its runner's and the judges' grading it, on a client with that task's own budget, so a task
 * that overruns starves only its own later cases. Counted here, not per UTC day: a run crossing midnight keeps its count.
 */
function liveTask(task: string, { provider, service, caps }: LiveRun) {
  const cap = caps[task];
  if (cap === undefined) throw new Error(`No live token cap for ${task} in evals/config.ts`);
  let spent = 0;
  const budget: TokenBudgetStore = {
    spentToday: async () => ({ spent, limit: cap }),
    add: async (_workspaceId, _day, tokens) => void (spent += tokens),
  };
  const ai = createAiClient({ provider, budget, service });
  const judge = liveJudge(ai);
  const suggestionJudge = liveSuggestionJudge(ai);
  const answer: Answer = async (name, golden) => {
    const runner = runners[name];
    if (!runner) throw new Error(`no runner for ${name}`);
    return runner(ai, golden, evalWorkspaceId);
  };
  return {
    answer,
    judge,
    matcher: liveMatcher(ai),
    suggestionJudge,
    judgeVerdict: liveJudgeVerdict(judge, suggestionJudge, liveMatch(ai)),
    tokens: (): TaskReport['tokens'] => ({ spent, cap }),
  };
}

const recorded = {
  answer: recordedAnswer,
  judge: recordedJudge,
  matcher: recordedMatcher,
  suggestionJudge: recordedSuggestionJudge,
  judgeVerdict: recordedJudgeVerdict,
  tokens: (): TaskReport['tokens'] => undefined,
};

/** Each task's cases in the order given, then the judge's own (task evals.judge): as recorded, or live. */
export async function runEval(
  tasks: [string, GoldenCase[]][],
  judgeCases: JudgeCase[],
  live: LiveRun | undefined,
  log: (line: string) => void,
  /** `--repeat` (AIV-P1-160): each task's cases this many times, each pass on its own budget; the judge's once. */
  repeat = 1,
): Promise<TaskReport[]> {
  const reports: TaskReport[] = [];
  const keep = (report: TaskReport, tokens: TaskReport['tokens']) => {
    const kept = tokens ? { ...report, tokens } : report;
    for (const line of caseLines(kept)) log(line);
    reports.push(kept);
  };
  for (const [task, cases] of tasks) {
    if (live && !runners[task]) {
      log(`SKIP ${task}: no prompt registered yet, so nothing to run live (the recorded answers still gate CI)`);
      continue;
    }
    // shortcut: the AI service has internal ingress only, so a GitHub runner cannot reach it; its live run needs a
    // runner inside the environment (AI_SERVICE_URL). The recorded answers still gate CI. Upgrade with a self-hosted runner.
    if (live && Object.hasOwn(serviceTasks, task) && !live.service) {
      log(`SKIP ${task}: served by the AI service and AI_SERVICE_URL is not set`);
      continue;
    }
    const outputs = new Map<string, unknown[]>();
    for (let pass = 1; pass <= repeat; pass++) {
      const run = live ? liveTask(task, live) : recorded;
      const answer: Answer = async (name, golden) => {
        const output = await run.answer(name, golden);
        outputs.set(golden.id, [...(outputs.get(golden.id) ?? []), output]);
        return output;
      };
      const report = await evaluateTask(task, cases, answer, run.judge, run.matcher, run.suggestionJudge);
      // The last of several passes carries the spreads; a run that errored gave no answer, so its case spreads over the rest.
      keep(
        repeat > 1 && pass === repeat
          ? {
              ...report,
              spreads: cases.flatMap((golden) => spreadOf(task, golden, outputs.get(golden.id) ?? []) ?? []),
            }
          : report,
        run.tokens(),
      );
    }
  }
  if (judgeCases.length) {
    const run = live ? liveTask('evals.judge', live) : recorded;
    keep(await evaluateJudge(judgeCases, run.judgeVerdict), run.tokens());
  }
  return reports;
}
