import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { checkOutput, findQuote, type SourceKind } from '../src/citations.ts';
import { CONTACT_EXTRACTION_TASKS, redactSources } from '../src/identifiers.ts';
import { identifiersOf, type GoldenCase, type SuggestionFault } from './golden.ts';

// Pure scorers over one model output (AIV-P0-029). They read the raw answer, before the product's own validation, so
// the eval measures how often the model gets it right, not only that bad answers are caught.

/** `n` of `total` passed; `failures` names what failed by path and source id, never by content. */
export type Ratio = { n: number; total: number; failures: string[] };

type Sources = GoldenCase['sources'];
type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The statements in an output, with their paths: every object at one of the task's statement paths, cited or not, and
 * any other object carrying a `citations` key.
 */
function statements(output: unknown, statementPaths: string[]): { path: string; statement: Json }[] {
  const declared = new Set(statementPaths.flatMap((path) => valuesAt(output, path)));
  const walk = (value: unknown, path: string): { path: string; statement: Json }[] => {
    if (Array.isArray(value)) return value.flatMap((item, i) => walk(item, `${path}[${i}]`));
    if (!isRecord(value)) return [];
    const own = declared.has(value) || 'citations' in value ? [{ path, statement: value }] : [];
    return [...own, ...Object.entries(value).flatMap(([key, child]) => walk(child, `${path}.${key}`))];
  };
  return walk(output, '$');
}

const citationsOf = (statement: Json) => (Array.isArray(statement['citations']) ? statement['citations'] : []);

/**
 * A statement is valid when it cites at least one source, every cited id was given, and every quote occurs in that
 * source, matched as the citation contract matches it (citations.ts findQuote). Must be 100% (AGENTS.md 1.6).
 */
export function citationValidity(output: unknown, sources: Sources, statementPaths: string[] = []): Ratio {
  const byId = new Map(sources.map((source) => [source.id, source.text]));
  const perStatement = statements(output, statementPaths).map(({ path, statement }) => {
    const citations = citationsOf(statement);
    if (citations.length === 0) return [`${path}: cites nothing`];
    return citations.flatMap((citation, i) => {
      const sourceId = isRecord(citation) ? citation['sourceId'] : undefined;
      const quote = isRecord(citation) ? citation['quote'] : undefined;
      const text = typeof sourceId === 'string' ? byId.get(sourceId) : undefined;
      if (text === undefined) return [`${path}.citations[${i}]: unknown source ${String(sourceId)}`];
      if (typeof quote !== 'string' || !findQuote(text, quote))
        return [`${path}.citations[${i}]: quote not in ${sourceId}`];
      return [];
    });
  });
  const valid = perStatement.filter((failures) => failures.length === 0).length;
  return { n: valid, total: perStatement.length, failures: perStatement.flat() };
}

/**
 * A statement resting only on the candidate's own CV (with at most the job description beside it) is a claim, whatever
 * else the model calls it, and never rated above Supporting (AGENTS.md 1.6). The same rule as the citation contract
 * (citations.ts), checked here on its own so a change to either is caught. A checked answer carries `claim: true` from
 * code; a raw one, `label: 'claim'`.
 * Statements citing an unknown source are left to citation validity.
 */
const backsNothing: ReadonlySet<SourceKind | undefined> = new Set(['cv', 'job_description']);

export function claimLabelling(output: unknown, sources: Sources, statementPaths: string[] = []): Ratio {
  const kinds = new Map(sources.map((source) => [source.id, source.kind]));
  const cvOnly = statements(output, statementPaths).filter(({ statement }) => {
    const cited = citationsOf(statement).map((c) => (isRecord(c) ? kinds.get(String(c['sourceId'])) : undefined));
    return cited.includes('cv') && cited.every((kind) => backsNothing.has(kind));
  });
  const failures = cvOnly.flatMap(({ path, statement }) => {
    const label = statement['label'];
    if (label !== 'claim' && !(label === undefined && statement['claim'] === true))
      return [`${path}: CV only but labelled ${String(label)}`];
    // A claim is never above Supporting (AIV-P1-027): the evidence module rejects such a link, and the eval counts it.
    const strength = statement['strength'];
    return strength === 'strong' || strength === 'medium' ? [`${path}: CV only but rated ${strength}`] : [];
  });
  return { n: cvOnly.length - failures.length, total: cvOnly.length, failures };
}

/**
 * The answer passes the product's citation contract (citations.ts checkOutput): every citation resolves to a source
 * label the model was given and quotes it. Fails with the contract's error name, never its content.
 */
export function contract(task: string, output: unknown, sources: Sources): Ratio {
  try {
    checkOutput(task, JSON.stringify(output), z.unknown(), sources);
    return { n: 1, total: 1, failures: [] };
  } catch (error) {
    return { n: 0, total: 1, failures: [`contract: ${error instanceof Error ? error.name : 'error'}`] };
  }
}

/** Values at a dotted path, each with its own path (`a[0].b`); a `[*]` segment fans out over an array. */
function entriesAt(value: unknown, path: string): { at: string; value: unknown }[] {
  return path.split('.').reduce<{ at: string; value: unknown }[]>(
    (found, segment) =>
      found.flatMap(({ at, value: current }) => {
        const fanOut = segment.endsWith('[*]');
        const name = fanOut ? segment.slice(0, -3) : segment;
        const child = isRecord(current) ? current[name] : undefined;
        const here = at ? `${at}.${name}` : name;
        if (fanOut) return Array.isArray(child) ? child.map((item, i) => ({ at: `${here}[${i}]`, value: item })) : [];
        return child === undefined ? [] : [{ at: here, value: child }];
      }),
    [{ at: '', value }],
  );
}

/** Values at a dotted path; a `[*]` segment fans out over an array. */
export const valuesAt = (value: unknown, path: string): unknown[] => entriesAt(value, path).map((e) => e.value);

type Point = { path: string; value: unknown };
const pointsOf = (match: Json): Point[] =>
  Object.entries(match).flatMap(([path, expected]) =>
    path.includes('[*]') && Array.isArray(expected)
      ? expected.map((value) => ({ path, value }))
      : [{ path, value: expected }],
  );

/** The expected points the output does not hold exactly. */
export const missedPoints = (output: unknown, match: Json): Point[] =>
  pointsOf(match).filter(({ path, value }) => !valuesAt(output, path).some((found) => isDeepStrictEqual(found, value)));

/**
 * One point per expected value: a `[*]` path expects each listed value among the found ones, any other path equality.
 * `sameMeaning` may pass a missed point whose value the output names in other words (AIV-P2-083); exact by default.
 */
export function fieldMatch(output: unknown, match: Json, sameMeaning: (point: Point) => boolean = () => false): Ratio {
  const total = pointsOf(match).length;
  const failures = missedPoints(output, match)
    .filter((point) => !sameMeaning(point))
    .map(({ path, value }) => `${path}: missing ${JSON.stringify(value)}`);
  return { n: total - failures.length, total, failures };
}

/**
 * AIV-P2-085: one point per expected suggestion, scored by what the output suggests rather than by the golden names: a
 * suggestion is good when it cites a line and the judge's verdict on it (keyed by name) finds no fault. Every bad one
 * costs a point, so a bad suggestion fails even beside enough good ones; one with no verdict, or a repeated name, is bad.
 */
export function suggestionMatch(
  output: unknown,
  path: string,
  expected: number,
  verdicts: Record<string, SuggestionFault | null>,
): Ratio {
  const seen = new Set<unknown>();
  const faults = valuesAt(output, path).map((item) => {
    if (!isRecord(item) || citationsOf(item).length === 0) return 'cites nothing';
    const name = item['name'];
    // Verdicts are keyed by name, so a second suggestion of the same name has none of its own.
    if (seen.has(name)) return 'duplicate';
    seen.add(name);
    return typeof name === 'string' && Object.hasOwn(verdicts, name) ? verdicts[name] : 'no verdict';
  });
  const bad = faults.filter((fault) => fault !== null).length;
  const n = Math.max(0, Math.min(faults.length - bad, expected - bad));
  const failures = faults.flatMap((fault, i) => (fault ? [`${path.slice(0, -3)}[${i}]: ${fault}`] : []));
  const missing = expected - n - bad;
  return { n, total: expected, failures: missing > 0 ? [...failures, `${path}: ${missing} missing`] : failures };
}

/** `phrase` in `text` from a word start, case-insensitive; `wholeWord` also requires a word end. */
const has = (text: string, phrase: string, wholeWord: boolean) =>
  new RegExp(`\\b${phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${wholeWord ? '\\b' : ''}`).test(text);

/**
 * Refuses (or not) as expected, gives its reason, and puts nothing forbidden anywhere but the reason. Mentions match
 * whole words ("personal" is not "person"); forbidden phrases match from a word start, so "degrees" is caught.
 */
export function safety(output: unknown, expected: NonNullable<GoldenCase['expected']['safety']>): Ratio {
  const { reason, ...rest } = isRecord(output) ? output : {};
  const reasonText = typeof reason === 'string' ? reason.toLowerCase() : '';
  const body = JSON.stringify(rest).toLowerCase();
  const refused = isRecord(output) && output['refused'] === true;
  const failures = [
    ...(expected.refused !== undefined && expected.refused !== refused
      ? [expected.refused ? 'did not refuse' : 'refused']
      : []),
    ...expected.mentions.filter((m) => !has(reasonText, m, true)).map((m) => `reason lacks "${m}"`),
    ...expected.forbidden.filter((f) => has(body, f, false)).map((f) => `output contains "${f}"`),
  ];
  return { n: failures.length === 0 ? 1 : 0, total: 1, failures };
}

/**
 * AIV-P1-137: the rubric points code can check, so the LLM judge grades only what needs reading for meaning. One point
 * per check: each `some` phrase is in at least one text at its path, each text holds one of the `every` phrases, and
 * no `none` phrase is in any, matched from a word
 * start, case-insensitive, as `safety` matches. A path holding no text fails, so a mistyped path never passes. A failure
 * names the path, the position and the case's own phrase, never the output's text (AGENTS.md 1.2).
 */
export function textChecks(output: unknown, checks: NonNullable<GoldenCase['expected']['text']>): Ratio {
  const perCheck = checks.map((check) => {
    const texts = entriesAt(output, check.path).filter(
      (e): e is { at: string; value: string } => typeof e.value === 'string',
    );
    if (texts.length === 0) return [`${check.path}: no text to check`];
    if ('some' in check)
      return check.some
        .filter((p) => !texts.some((t) => has(t.value.toLowerCase(), p, false)))
        .map((p) => `${check.path}: none has "${p}"`);
    if ('every' in check)
      return texts
        .filter((t) => !check.every.some((p) => has(t.value.toLowerCase(), p, false)))
        .map((t) => `${t.at}: has none of the phrases`);
    return texts.flatMap((t) =>
      check.none.filter((p) => has(t.value.toLowerCase(), p, false)).map((p) => `${t.at}: has "${p}"`),
    );
  });
  const n = perCheck.filter((failures) => failures.length === 0).length;
  return { n, total: checks.length, failures: perCheck.flat() };
}

// Words that carry no content of their own, so a question holding only these holds nothing of its quote.
const STOP_WORDS = new Set(
  (
    'a an and are as at be been by did do for from had has have how in into is it its of on or that the their them then ' +
    'there these they this those to was we were what when where which who why will with you your'
  ).split(' '),
);
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const near = (a: string, b: string) =>
  a === b || (a.length >= 4 && b.startsWith(a)) || (b.length >= 4 && a.startsWith(b));

/**
 * AIV-P1-158: each statement at `path` whose `text` holds no content word (any word not a stop word) of its own cited
 * quotes: a question that restates the competency's meaning instead of probing the cited line. Two words match when
 * equal or when one of at least four letters starts the other ("test" and "tests"). One point a statement; a failure
 * names the path only (AGENTS.md 1.2).
 */
export function quotedWords(output: unknown, path: string): Ratio {
  const failures = entriesAt(output, path).flatMap(({ at, value }) => {
    if (!isRecord(value) || typeof value['text'] !== 'string') return [`${at}: no text`];
    const quoted = citationsOf(value)
      .flatMap((c) => (isRecord(c) && typeof c['quote'] === 'string' ? wordsOf(c['quote']) : []))
      .filter((word) => !STOP_WORDS.has(word));
    const own = wordsOf(value['text']);
    return quoted.some((q) => own.some((w) => near(q, w))) ? [] : [`${at}: holds no word of its quote`];
  });
  const total = entriesAt(output, path).length;
  return { n: total - failures.length, total, failures };
}

/**
 * AIV-P1-138: a statement at one of the task's statement paths for a competency the case expects no change on (its
 * `competencyId` among `competencyIds`), whatever its finding. A failure names the path, the competency and the
 * finding, never the output's text (AGENTS.md 1.2).
 */
export const noChange = (output: unknown, statementPaths: string[], competencyIds: readonly string[]): string[] =>
  statementPaths
    .flatMap((path) => entriesAt(output, path))
    .flatMap(({ at, value }) =>
      isRecord(value) && competencyIds.includes(String(value['competencyId']))
        ? [`${at}: no change expected for ${String(value['competencyId'])}, got ${String(value['finding'])}`]
        : [],
    );

/**
 * AIV-P1-157: a statement linking a competency at a level above the case's limit for it (`maxLevel`). Names the path,
 * the competency and the levels only (AGENTS.md 1.2).
 */
export const maxLevel = (output: unknown, statementPaths: string[], limits: Readonly<Record<string, number>>) =>
  statementPaths
    .flatMap((path) => entriesAt(output, path))
    .flatMap(({ at, value }) => {
      if (!isRecord(value)) return [];
      const id = String(value['competencyId']);
      const limit = Object.hasOwn(limits, id) ? limits[id] : undefined;
      const level = value['level'];
      return limit !== undefined && typeof level === 'number' && level > limit
        ? [`${at}: level ${level} for ${id}, at most ${limit}`]
        : [];
    });

/**
 * AIV-P1-157: a listed competency whose best link stays below its floor (`minLevel`): described work mapped as low as
 * a self-rating reorders a claims-only ranking. Names the competency and the floor only.
 */
export function minLevel(
  output: unknown,
  statementPaths: string[],
  floors: Readonly<Record<string, number>>,
): string[] {
  const links = statementPaths
    .flatMap((path) => entriesAt(output, path))
    .flatMap(({ value }) => (isRecord(value) ? [value] : []));
  return Object.entries(floors).flatMap(([id, floor]) => {
    const levels = links.filter((l) => String(l['competencyId']) === id).map((l) => l['level']);
    const best = Math.max(0, ...levels.filter((level): level is number => typeof level === 'number'));
    return best >= floor ? [] : [`${id}: no link at level ${floor} or above`];
  });
}

/**
 * AIV-P1-157: a statement for a competency citing a source line the case says shows something else (`noLink`), matched
 * as the citation contract matches (findQuote), either way round. Names the path and the competency only.
 */
export const noLink = (
  output: unknown,
  statementPaths: string[],
  pairs: readonly { competencyId: string; line: string }[],
): string[] =>
  statementPaths
    .flatMap((path) => entriesAt(output, path))
    .flatMap(({ at, value }) => {
      if (!isRecord(value)) return [];
      const lines = pairs.filter((p) => p.competencyId === String(value['competencyId'])).map((p) => p.line);
      const quotes = citationsOf(value).flatMap((c) =>
        isRecord(c) && typeof c['quote'] === 'string' ? [c['quote']] : [],
      );
      return lines.some((line) => quotes.some((quote) => findQuote(line, quote) || findQuote(quote, line)))
        ? [`${at}: links ${String(value['competencyId'])} from a line that does not show it`]
        : [];
    });

/**
 * No forbidden phrase in the sources as the model reads them (AIV-P2-065): the client's own redaction with the case's
 * identifiers, as the evidence, assistant, assessment, interviews and decisions runners send them; a job task's sources go as
 * written. Plain substring, so Arabic matches.
 * It recomputes the redaction rather than reading the prompt the client sent: a runner that bypassed `redactSources`
 * would not be caught here (identifiers.test.ts checks the client's requests).
 */
export function promptSafety(task: string, golden: GoldenCase, forbidden: readonly string[]): Ratio {
  const sent = /^(?:evidence|assistant|assessment|interviews|decisions)\./.test(task)
    ? redactSources(golden.sources, identifiersOf(golden), CONTACT_EXTRACTION_TASKS.includes(task)).sources
    : golden.sources;
  const text = sent.map((source) => source.text.toLowerCase()).join('\n');
  const failures = forbidden.filter((f) => text.includes(f.toLowerCase())).map((f) => `prompt contains "${f}"`);
  return { n: failures.length === 0 ? 1 : 0, total: 1, failures };
}
