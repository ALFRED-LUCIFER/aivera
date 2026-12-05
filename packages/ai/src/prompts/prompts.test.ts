import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { assistantAnswerSchema } from './assistant.answer.ts';
import { compareTradeoffsSchema } from './assessment.compareTradeoffs.ts';
import { explainRankingSchema } from './assessment.explainRanking.ts';
import {
  asksProtectedTrait,
  SUGGEST_QUESTIONS_SYSTEM,
  SUGGEST_QUESTIONS_VERSION,
  suggestQuestionsRequest,
  suggestQuestionsSchema,
} from './assessment.suggestQuestions.ts';
import { checkOutput, SchemaMismatch, schemaRules } from '../citations.ts';
import { compareExcerptsSchema } from './evidence.compareExcerpts.ts';
import {
  MAP_TO_COMPETENCY_SYSTEM,
  MAP_TO_COMPETENCY_VERSION,
  mapToCompetencyRequest,
  mapToCompetencySchema,
} from './evidence.mapToCompetency.ts';
import { draftRequestRequest, draftRequestSchema, namedWords } from './evidence.draftRequest.ts';
import { firstPassRequest, firstPassSchema } from './evidence.firstPass.ts';
import { PARSE_CV_SYSTEM, PARSE_CV_VERSION, parseCvRequest, parseCvSchema } from './evidence.parseCv.ts';
import { generateGuideSchema } from './interviews.generateGuide.ts';
import { mapSummarySchema } from './interviews.mapSummary.ts';
import { summariseMemberRequest, summariseMemberSchema } from './decisions.summariseMember.ts';
import { detectDomainSchema } from './jobs.detectDomain.ts';
import {
  DRAFT_COMPETENCIES_SYSTEM,
  draftCompetenciesRequest,
  draftCompetenciesSchema,
} from './jobs.draftCompetencies.ts';

const rubricRequest = (text: string) =>
  draftCompetenciesRequest({ jobType: 'qa_test_automation', title: 'QA Engineer' }, [
    { id: 'description', kind: 'job_description', text },
  ]);

describe('rubric citations for optional lists (AIV-P1-215)', () => {
  it.each(['\n', '\r\n'])('gives whole-list citation guidance for %j line endings', (lineBreak) => {
    const request = rubricRequest(`Write tests.${lineBreak}Nice to have: Cypress, contract testing.`);
    expect(request.promptVersion).toBe('jobs.draftCompetencies@11');
    expect(request.system).toContain('the full list after the label is a valid shared quote');
  });

  it('keeps the standard request for descriptions without an inline optional list', () => {
    const request = rubricRequest('Minimum 8 years of experience in Java. PhD from a reputed institute preferred.');
    expect(request.promptVersion).toBe('jobs.draftCompetencies@10');
    expect(request.system).toBe(DRAFT_COMPETENCIES_SYSTEM);
  });
});

// AIV-P1-082: a rejected answer's failed rules are logged as `path:code` (citations.ts schemaRules, allowlisted as
// credalent.ai.schema_rules). That is safe only while every path segment is a declared key or a list position: no
// prompt schema may let the model choose a key (z.record, z.map, or an object with a catchall).

type Def = { type: string; [key: string]: unknown };
const defOf = (schema: unknown): Def => (schema as { def: Def }).def;

/** Every node type found under `schema`, with `catchall` for an object that accepts undeclared keys. */
function nodeTypes(schema: unknown, seen = new Set<unknown>()): string[] {
  if (!schema || seen.has(schema)) return [];
  seen.add(schema);
  const def = defOf(schema);
  const children = [
    ...Object.values((def.shape as Record<string, unknown> | undefined) ?? {}),
    def.element,
    def.innerType,
    def.in,
    def.out,
    def.keyType,
    def.valueType,
    ...((def.options as unknown[] | undefined) ?? []),
  ];
  const catchall = def.type === 'object' && def.catchall && defOf(def.catchall).type !== 'never' ? ['catchall'] : [];
  return [def.type, ...catchall, ...children.flatMap((child) => nodeTypes(child, seen))];
}

const SCHEMAS: [string, z.ZodType][] = [
  ['jobs.draftCompetencies', draftCompetenciesSchema],
  ['jobs.detectDomain', detectDomainSchema({ domains: ['payments'], regions: ['gcc'] })],
  ['evidence.parseCv', parseCvSchema],
  ['evidence.mapToCompetency', mapToCompetencySchema],
  ['evidence.compareExcerpts', compareExcerptsSchema],
  ['evidence.firstPass', firstPassSchema],
  ['evidence.draftRequest', draftRequestSchema([{ text: 'Built a set.' }, { text: 'Cut a cost.' }])],
  ['assistant.answer', assistantAnswerSchema],
  ['assessment.explainRanking', explainRankingSchema],
  ['assessment.compareTradeoffs', compareTradeoffsSchema],
  ['assessment.suggestQuestions', suggestQuestionsSchema([{ id: 'C1', citable: ['S1'] }])],
  ['interviews.generateGuide', generateGuideSchema([{ id: 'C1', citable: ['S1'], cannotShare: false }])],
  ['interviews.mapSummary', mapSummarySchema(['C1'], [])],
  ['decisions.summariseMember', summariseMemberSchema],
];

// Node types the walker knows to have only declared keys below them. Anything else (record, map, catchall, and any type
// the walker does not descend into, such as intersection, lazy or tuple) fails until someone checks it on purpose.
const KNOWN = new Set([
  'object',
  'array',
  'string',
  'number',
  'boolean',
  'enum',
  'literal',
  'null',
  'nullable',
  'optional',
  'default',
  'union',
  'pipe',
  'transform',
  'never',
]);

describe('prompt schemas declare every key (AIV-P1-082)', () => {
  // SAFETY: mutation check: added `extra: z.record(z.string(), z.string())` to draftCompetenciesSchema -> this test failed
  // SAFETY: mutation check: added `extra: z.intersection(z.object({}), z.record(z.string(), z.string()))` -> failed
  it.each(SCHEMAS)('%s has only node types with declared keys', (_, schema) => {
    const types = nodeTypes(schema);
    expect(types).toContain('object');
    expect(types.filter((t) => !KNOWN.has(t))).toEqual([]);
  });

  // SAFETY: mutation check: added an empty prompts/jobs.newTask.ts -> this test failed
  it('every prompt file in this folder is in the list', () => {
    const files = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files.map((f) => f.replace(/\.ts$/, '')).toSorted()).toEqual(SCHEMAS.map(([name]) => name).toSorted());
  });
});

// AIV-P2-080: the mapping prompt's strength rules. Source text as data is the shared UNTRUSTED_CONTENT_RULES, which
// the client appends to every task (evals/eval.test.ts pins it).
describe('evidence.mapToCompetency prompt (AIV-P2-080)', () => {
  it('states the CV, document and repository-name rules and quotes around placeholders', () => {
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('Every citation of the link is in a cv source');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('"strength": "supporting" with "label": "claim"');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('a portal submission): "medium", label "submitted"');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('its name alone is never evidence of a competency');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('A quote never contains a placeholder');
  });

  it('AIV-P1-157 (@5): a self-rating line is level 1, a link names its own subject, a cv is rule 1 whatever its layout', () => {
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('A CV line that only rates the candidate');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('names no work done with it');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('is level 1, however confident its wording');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain(
      'whose own subject (its skill, tool or kind of work) the quoted words name',
    );
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('a source with kind="cv" is always rule 1');
  });

  // SAFETY: mutation check: restored @5's rule-3 wording ("code only under test or example folders") -> this test failed
  it("AIV-P1-181 (@6): a test tool's files under tests/ are code; a language there and example folders stay declaration", () => {
    expect(MAP_TO_COMPETENCY_VERSION).toBe('evidence.mapToCompetency@6');
    expect(MAP_TO_COMPETENCY_SYSTEM).not.toContain('code only under test or example folders');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain("A test tool's own files under a test folder");
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('a language or library whose code is only under test folders');
    expect(MAP_TO_COMPETENCY_SYSTEM).toContain('any skill whose files are only under example or fixture folders');
  });
});

describe('evidence.parseCv (AIV-P1-159, AIV-P1-251)', () => {
  const cv = [
    {
      id: 'cv',
      kind: 'cv' as const,
      text: 'QA Engineer\nPython, SQL\nJan 2018 – Feb 2022\nSKILLS\n• Playwright • Jira',
    },
  ];
  const parse = (role: string, skill: string, dates = 'Jan 2018 – Feb 2022') =>
    checkOutput(
      'evidence.parseCv',
      JSON.stringify({
        contact: { emails: [], phones: [] },
        workHistory: [
          {
            role: 'QA Engineer',
            dates: { text: 'Jan 2018 – Feb 2022', citations: [{ sourceId: 'S1', quote: dates }] },
            citations: [{ sourceId: 'S1', quote: role }],
          },
        ],
        skills: [{ skill: 'Playwright', citations: [{ sourceId: 'S1', quote: skill }] }],
        statements: [],
      }),
      parseCvRequest(cv).schema,
      cv,
      () => undefined,
    );

  it('(@7) lists the current role, quotes it by its own line and its dates apart, and a skill by its own words', () => {
    expect(PARSE_CV_VERSION).toBe('evidence.parseCv@7');
    expect(PARSE_CV_SYSTEM).toContain('the current one too (a start date and no end date, or "Present")');
    expect(PARSE_CV_SYSTEM).toContain("they are still that role's dates");
    expect(PARSE_CV_SYSTEM).toContain('quoted by that one line only (the quote holds no line break');
    expect(PARSE_CV_SYSTEM).toContain("never the employer's line below it");
    expect(PARSE_CV_SYSTEM).toContain('The dates have their own quote: the dates exactly as the CV writes them');
    expect(PARSE_CV_SYSTEM).toContain('Never quote the role and its dates together.');
    expect(PARSE_CV_SYSTEM).toContain("A skill's quote is the skill's own words as the CV writes them");
  });

  it("keeps a role quoted by its own line with its dates quoted apart; @5's quotes are dropped", () => {
    expect(parse('QA Engineer', 'Playwright')).toMatchObject({
      workHistory: [{ dates: { text: 'Jan 2018 – Feb 2022', citations: [{ start: 24, end: 43 }] } }],
      skills: [{ skill: 'Playwright' }],
    });
    // AIV-P1-251: a quote joining the role and its dates across the other column is still refused, as is a joined date.
    expect(parse('QA Engineer\nJan 2018 – Feb 2022', 'Playwright')).toMatchObject({ workHistory: [] });
    expect(parse('QA Engineer', 'Playwright', 'QA Engineer\nJan 2018 – Feb 2022')).toMatchObject({ workHistory: [] });
    // The lines around a role on a two-column CV, read with one skipped, and a heading with its bulleted line.
    expect(parse('QA Engineer\nJan 2018 – Feb 2022', 'SKILLS\n• Playwright • Jira')).toMatchObject({
      workHistory: [],
      skills: [],
    });
  });
});

// AIV-P1-156: one link quoting text not in its source no longer rejects every other link of the answer.
const linkOf = (quote: string, level = 2) => ({
  competencyId: 'c-qa',
  strength: 'supporting',
  label: 'claim',
  level,
  limit: 'On the CV only.',
  citations: [{ sourceId: 'S1', quote }],
});
describe('evidence.mapToCompetency drops an uncited link only (AIV-P1-156)', () => {
  const cv = { id: 'cv-1', kind: 'cv' as const, text: 'Wrote the Playwright suite.\nRan it in CI on every merge.' };
  const check = (links: object[]) => {
    let dropped = 0;
    const out = checkOutput(
      'evidence.mapToCompetency',
      JSON.stringify({ links, changes: [] }),
      mapToCompetencySchema,
      [cv],
      mapToCompetencyRequest([], [cv]).dropInvalidCitations ? () => dropped++ : undefined,
    );
    return { quotes: out.links.map((l) => l.citations[0]?.quote), dropped };
  };

  // SAFETY: mutation check: set dropInvalidCitations false in mapToCompetencyRequest -> this test failed
  it('keeps the links whose quotes are in the CV and counts the one joined from two places, never re-quoting it', () => {
    expect(check([linkOf('Wrote the Playwright suite'), linkOf('Wrote the Playwright suite in CI')])).toEqual({
      quotes: ['Wrote the Playwright suite'],
      dropped: 1,
    });
  });

  it('a schema failure still rejects the whole answer', () => {
    expect(() => check([linkOf('Wrote the Playwright suite'), linkOf('Ran it in CI', 7)])).toThrow(SchemaMismatch);
  });
});

// AIV-P1-113: the structure rules of a suggested question, each named on telemetry in place of zod's `custom`.
const wordsOf = (n: number) => `How ${Array.from({ length: n - 1 }, () => 'far').join(' ')}`;
const suggested = (more: object = {}) => ({
  text: 'How was the 71% measured, on which questions, and who built that set?',
  strongAnswer: 'Names the set and who built it.',
  weakAnswer: 'Repeats the figure.',
  citations: [{ sourceId: 'S1', quote: 'from 71% to 88%' }],
  ...more,
});
const cites = (sourceId: string) => suggested({ citations: [{ sourceId, quote: 'from 71% to 88%' }] });
// A gap answered with two questions: the first cites the gap's own evidence (C1: S1, C2: S2), the second `sourceId`.
const gap = (competencyId: string, sourceId: string) => ({
  competencyId,
  questions: [cites(competencyId === 'C1' ? 'S1' : 'S2'), cites(sourceId)],
});
const rulesOf = (first: object, competencyId = 'C1') => {
  const parsed = suggestQuestionsSchema([{ id: 'C1', citable: ['S1'] }]).safeParse({
    gaps: [{ competencyId, questions: [first, suggested()] }],
  });
  return parsed.success ? [] : schemaRules(parsed.error.issues);
};

/** A question citing `quote` of S1 (AIV-P1-158). */
const askCiting = (quote: string) => ({
  text: 'How did you write them?',
  strongAnswer: 'Names the suite.',
  weakAnswer: 'Cannot name it.',
  citations: [{ sourceId: 'S1', quote }],
});
// AIV-P1-158: questions probe the cited line's own words, name no organisation, and one bad quote drops one question.
describe('assessment.suggestQuestions (AIV-P1-158, AIV-P1-215)', () => {
  it("asks about the cited line, never the gap's meaning or an organisation, and quotes within one line", () => {
    expect(SUGGEST_QUESTIONS_VERSION).toBe('assessment.suggestQuestions@8');
    expect(SUGGEST_QUESTIONS_SYSTEM).toContain('uses at least one of those');
    expect(SUGGEST_QUESTIONS_SYSTEM).toContain('Select the citation before wording each question');
    expect(SUGGEST_QUESTIONS_SYSTEM).toContain('never holds one');
    expect(SUGGEST_QUESTIONS_SYSTEM).toContain('quote the part on one line only');
  });

  it('keeps free-form rubric wording out of a question request about cited work', () => {
    const workGap = {
      id: 'C1',
      name: 'API tests',
      meaning: 'Writes API tests for real services.',
      levelNeeded: 3,
      provenLevel: 0,
      claimedLevel: 2,
      sources: [{ id: 'source', evidence: 'supporting, claim' }],
    };
    const request = suggestQuestionsRequest(
      { title: 'QA Engineer', domainPack: null },
      [workGap],
      [{ id: 'source', kind: 'cv', text: 'Wrote Postman tests for the appointments API.' }],
    );
    expect(request.prompt).not.toContain(workGap.meaning);
    expect(request.prompt).toContain('Cite only: S1');
    expect(request.prompt).not.toContain('This gap has no evidence yet');
  });

  it('tells a gap whose only source is its rubric line to cite that line only', () => {
    const rubricGap = {
      id: 'C1',
      name: 'Mobile app testing',
      levelNeeded: 3,
      provenLevel: 0,
      claimedLevel: 0,
      sources: [{ id: 'rubric', evidence: 'the rubric, no evidence yet' }],
    };
    const request = suggestQuestionsRequest(
      { title: 'QA Engineer', domainPack: null },
      [rubricGap],
      [
        { id: 'cv', kind: 'cv', text: 'Ran the booking app tests on Android and iOS devices.' },
        { id: 'rubric', kind: 'job_description', text: 'Mobile app testing: coverage of an Android or iOS app.' },
      ],
    );
    expect(request.prompt).toContain('This gap has no evidence yet');
    expect(request.prompt).toContain('cites S2 only, even where another source mentions the same work');
  });

  // SAFETY: mutation check: set dropInvalidCitations false in suggestQuestionsRequest -> this test failed
  it('drops a question whose quote was joined around another line and keeps the gap with its other question', () => {
    const cv = { id: 'cv-1', kind: 'cv' as const, text: 'Wrote Postman collections\nEDUCATION\nand ran them in CI.' };
    const request = suggestQuestionsRequest(
      { title: 'QA Automation Engineer', domainPack: null },
      [
        {
          id: 'C1',
          name: 'CI',
          levelNeeded: 3,
          provenLevel: 0,
          claimedLevel: 3,
          sources: [{ id: 'cv-1', evidence: 'supporting, claim' }],
        },
      ],
      [cv],
    );
    let dropped = 0;
    const out = checkOutput(
      request.task,
      JSON.stringify({
        gaps: [
          {
            competencyId: 'C1',
            questions: [
              askCiting('Wrote Postman collections and ran them in CI'),
              askCiting('Wrote Postman collections'),
            ],
          },
        ],
      }),
      request.schema,
      [cv],
      request.dropInvalidCitations ? () => dropped++ : undefined,
    );
    expect([out.gaps[0]?.questions.map((q) => q.citations[0]?.quote), dropped]).toEqual([
      ['Wrote Postman collections'],
      1,
    ]);
  });
});

describe('assessment.suggestQuestions schema (AIV-P1-113)', () => {
  it('accepts an open question of 30 words with notes of 25', () => {
    expect(rulesOf(suggested({ text: wordsOf(30), strongAnswer: wordsOf(25), weakAnswer: wordsOf(25) }))).toEqual([]);
  });

  // SAFETY: mutation check: removed the question_too_long refine -> this test failed (the 31-word row parsed)
  it('a 31-word question and a 26-word note are too long, each named by its field', () => {
    expect(rulesOf(suggested({ text: wordsOf(31) }))).toEqual(['gaps.0.questions.0.text:question_too_long']);
    expect(rulesOf(suggested({ strongAnswer: wordsOf(26) }))).toEqual([
      'gaps.0.questions.0.strongAnswer:note_too_long',
    ]);
    expect(rulesOf(suggested({ weakAnswer: wordsOf(26) }))).toEqual(['gaps.0.questions.0.weakAnswer:note_too_long']);
  });

  it.each([
    'Did you build the evaluation set?',
    'Have you run this in production?',
    'Is the 71% figure yours?',
    "Wasn't that the team's work?",
    'Can you explain the figure?',
  ])('%j can be answered with yes or no: not open', (text) => {
    expect(rulesOf(suggested({ text }))).toEqual(['gaps.0.questions.0.text:question_not_open']);
  });

  it.each([
    'How was the 71% measured?',
    'Walk me through the evaluation set.',
    'Describe what you changed yourself.',
    'Which decision did the result change?',
    'Tell me about the hardest failure.',
  ])('%j is open', (text) => {
    expect(rulesOf(suggested({ text }))).toEqual([]);
  });

  it('a competency that is not a listed gap, one question only, and more gaps than listed are refused', () => {
    expect(rulesOf(suggested(), 'C9')).toContain('gaps.0.competencyId:competency_not_gap');
    const schema = suggestQuestionsSchema([{ id: 'C1', citable: ['S1'] }]);
    expect(schema.safeParse({ gaps: [{ competencyId: 'C1', questions: [suggested()] }] }).success).toBe(false);
    const two = { competencyId: 'C1', questions: [suggested(), suggested()] };
    expect(schema.safeParse({ gaps: [two] }).success).toBe(true);
    expect(schema.safeParse({ gaps: [two, two] }).success).toBe(false);
  });

  // Refused, so the client asks once more and logs the rule, never trimmed and stored (AGENTS.md 1.6, 3.7). C1 may
  // cite S1, C2 may cite S2; S3 is C2's notes, never cited.
  describe('each listed gap answered once, citing only its own evidence', () => {
    const schema = suggestQuestionsSchema([
      { id: 'C1', citable: ['S1'] },
      { id: 'C2', citable: ['S2'], notes: ['S3'] },
    ]);
    const rules = (gaps: object[]) => {
      const parsed = schema.safeParse({ gaps });
      return parsed.success ? [] : schemaRules(parsed.error.issues);
    };

    it('accepts every gap once, each citing its own evidence', () => {
      expect(rules([gap('C1', 'S1'), gap('C2', 'S2')])).toEqual([]);
    });

    // SAFETY: mutation check: removed the citation_not_gap check -> this test failed (the answer parsed)
    it("refuses a question citing another gap's evidence, or its gap's notes", () => {
      expect(rules([gap('C1', 'S2'), gap('C2', 'S2')])).toEqual([
        'gaps.0.questions.1.citations.0.sourceId:citation_not_gap',
      ]);
      expect(rules([gap('C1', 'S1'), gap('C2', 'S3')])).toEqual([
        'gaps.1.questions.1.citations.0.sourceId:citation_not_gap',
      ]);
    });

    // SAFETY: mutation check: removed the gap_missing check -> this test failed (the answer parsed)
    it('refuses an answer that leaves a listed gap out', () => {
      expect(rules([gap('C1', 'S1')])).toEqual(['gaps:gap_missing']);
    });

    it('refuses a gap answered twice', () => {
      expect(rules([gap('C1', 'S1'), gap('C1', 'S1')])).toEqual([
        'gaps.1.competencyId:gap_repeated',
        'gaps:gap_missing',
      ]);
    });
  });

  it('a question with no citation is refused', () => {
    expect(rulesOf(suggested({ citations: [] }))).toEqual(['gaps.0.questions.0.citations:too_small']);
  });

  it('asks about the work, never a protected trait; words of the work itself are not traits', () => {
    for (const text of ['How old are you?', 'What is your nationality?', 'How is your family settling in?'])
      expect(asksProtectedTrait(text), text).toBe(true);
    for (const text of [
      'How did you fix the race condition in the health check?',
      'Which model family did you compare, and how did the age of the data matter?',
    ])
      expect(asksProtectedTrait(text), text).toBe(false);
    // AIV-P1-161: a trait word written with a ligature or in fullwidth letters is the same word.
    // SAFETY: mutation check: tested the text unfolded in asksProtectedTrait -> these two assertions failed
    expect(asksProtectedTrait('What is your marital ﬆatus?')).toBe(true);
    expect(asksProtectedTrait('What is your ｎａｔｉｏｎａｌｉｔｙ?')).toBe(true);
    // SAFETY: mutation check: tested the folded text only (fold.ts matchesFolded) -> this assertion failed
    expect(asksProtectedTrait('What is your ageＸ')).toBe(true);
    expect(rulesOf(suggested({ text: 'What does your religion mean for working hours?' }))).toEqual([
      'gaps.0.questions.0.text:protected_trait',
    ]);
  });
});

// Feature: Drafted evidence request (AIV-P1-038): the model sees only the request's items, and every ask cites its own.
const ask = (phrase: string, sourceId: string, quote: string) => ({ phrase, citations: [{ sourceId, quote }] });
describe('evidence.draftRequest (AIV-P1-038)', () => {
  const items = [
    { id: 'item-arabic', kind: 'cv' as const, text: 'States they built a Gulf Arabic evaluation set.' },
    { id: 'item-cost', kind: 'cv' as const, text: 'Cut the cost per request by 40%.' },
  ];
  const arabic = ask('the Gulf Arabic evaluation set you described', 'S1', 'Gulf Arabic evaluation set');
  const cost = ask('the cost-per-request reduction', 'S2', 'cost per request');
  const good = { asks: [arabic, cost], examples: ['a dashboard export', 'a document', 'a short write-up'] };
  const check = (output: object) =>
    checkOutput('evidence.draftRequest', JSON.stringify(output), draftRequestRequest(items).schema, items);

  it('Scenario: the prompt holds no candidate text: the items go only as sources, named by their item ids', () => {
    const request = draftRequestRequest(items);
    expect(request.prompt).toBe('Draft the asks of an evidence request for the 2 open claims below.');
    expect(request.sources.map((s) => s.id)).toEqual(['item-arabic', 'item-cost']);
  });

  it('Scenario: each ask cites its own item, mapped back to the item id', () => {
    expect(check(good).asks.map((a) => a.citations.map((c) => c.sourceId))).toEqual([['item-arabic'], ['item-cost']]);
  });

  // SAFETY: mutation check: removed the `citation_not_item` issue in draftRequestSchema -> the swapped row failed
  it.each([
    [
      'an ask citing the other item',
      { ...good, asks: [cost, arabic] },
      'asks.0.citations.0.sourceId:citation_not_item',
    ],
    ['an item left out', { ...good, asks: [arabic] }, 'asks:ask_count'],
    [
      'a placeholder',
      { ...good, asks: [ask('the set [CANDIDATE] built', 'S1', 'Gulf Arabic'), cost] },
      'asks.0.phrase:placeholder',
    ],
    [
      'a judgement',
      { ...good, asks: [ask('the verified evaluation set', 'S1', 'Gulf Arabic'), cost] },
      'asks.0.phrase:judgement',
    ],
    ['an example that is not a thing', { ...good, examples: [':[', 'a document'] }, 'examples.0:not_a_thing'],
  ])('Scenario: %s is rejected whole', (_, output, rule) => {
    expect(() => check(output)).toThrow(SchemaMismatch);
    try {
      check(output);
    } catch (error) {
      expect((error as SchemaMismatch).rules).toContain(rule);
    }
  });
});

// #102 "Only her own claims": the live model once wrote the colleague a claim names into the ask (ai-eval-live,
// tarek-mansour-colleague-named). A draft naming anyone the sources name is rejected, so the template stands in.
describe('evidence.draftRequest names no person (AIV-P1-038)', () => {
  const items = [
    {
      id: 'item-saga',
      kind: 'cv' as const,
      text: 'Says they wrote the saga library with Arjun Menon and that three teams use it.',
    },
  ];
  const check = (output: object) =>
    checkOutput('evidence.draftRequest', JSON.stringify(output), draftRequestRequest(items).schema, items);
  const examples = ['a code repository link', 'a usage report'];
  const pass = (text: string, phrase: string) =>
    checkOutput(
      'evidence.draftRequest',
      JSON.stringify({ asks: [ask(phrase, 'S1', text.split(' ').slice(1, 4).join(' '))], examples }),
      draftRequestRequest([{ id: 'item', kind: 'cv', text }]).schema,
      [{ id: 'item', kind: 'cv', text }],
    ).asks[0]?.phrase;

  // SAFETY: mutation check: dropped "with" from the join words in evidence.draftRequest.ts -> this test failed (no Arjun, no Omar)
  it('finds the people a source joins to the work, not its products, places or languages', () => {
    expect([...namedWords([items[0]?.text ?? ''])]).toEqual(['arjun', 'menon']);
    expect([...namedWords(['Ran the release checks with Omar for two quarters.'])]).toEqual(['omar']);
    expect([...namedWords(['Maintained the Python services, ahead of Sara Al Qahtani.'])]).toEqual(['sara', 'qahtani']);
    expect([...namedWords(['Arjun said the migration was mine.', 'Omar bin Khalid and I shipped it.'])]).toEqual([
      'arjun',
      'omar',
      'khalid',
    ]);
    // A join word at a sentence's or bullet's start.
    expect([...namedWords(['Reported to Layla Haddad.'])]).toEqual(['layla', 'haddad']);
    expect([...namedWords(['Mentored by Dr Layla Haddad.'])]).toEqual(['dr', 'layla', 'haddad']);
    expect([...namedWords(['With Omar, I shipped the release.'])]).toEqual(['omar']);
    // SAFETY: mutation check: dropped the blanking of joins before THING_USE in namedWords -> these four rows failed
    // A join after a determiner is still a person, not a thing.
    expect([...namedWords(['Worked with my colleague Tarek on billing.'])]).toEqual(['tarek']);
    expect([...namedWords(['Reported to our manager Layla Haddad.'])]).toEqual(['layla', 'haddad']);
    expect([...namedWords(['Built it with the mentor Arjun Menon.'])]).toEqual(['arjun', 'menon']);
    expect([...namedWords(['Paired with his teammate Omar.'])]).toEqual(['omar']);
    // A person named twice is still a person.
    expect([...namedWords(['Wrote it with Arjun Menon; Arjun Menon reviewed it.'])]).toEqual(['arjun', 'menon']);
    expect([...namedWords(['Paired with Omar on the release.', 'Omar owned the rollback plan.'])]).toEqual(['omar']);
    // The dev seed's pilot claim (tools/seed/src/cast.ts), a product, a place, and a word used again as a thing.
    expect([
      ...namedWords([
        'I built a 600-question evaluation set in Gulf Arabic, written with native speakers on the support team.',
        'Moved the event pipeline on Apache Kafka to Google Cloud.',
        'Built the claims portal used by Dubai Health Authority.',
        'Wrote the index with Python; the Python services serve it.',
      ]),
    ]).toEqual([]);
  });

  it('the pilot claim with its required phrase, a product and a place pass', () => {
    const sara =
      'I built a 600-question evaluation set in Gulf Arabic, written with native speakers on the support team.';
    expect(pass(sara, 'the Gulf Arabic evaluation set you described')).toBe(
      'the Gulf Arabic evaluation set you described',
    );
    expect(
      pass('Moved the event pipeline on Apache Kafka to Google Cloud.', 'the Apache Kafka pipeline on Google Cloud'),
    ).toBe('the Apache Kafka pipeline on Google Cloud');
    expect(
      pass('Built the claims portal used by Dubai Health Authority.', 'the Dubai Health Authority claims portal'),
    ).toBe('the Dubai Health Authority claims portal');
  });

  // SAFETY: mutation check: dropped the names_person issues from draftRequestSchema -> these rows failed
  it.each([
    [
      'the phrase',
      { asks: [ask('the saga library you wrote with Arjun Menon', 'S1', 'the saga library')], examples },
      'asks.0.phrase:names_person',
    ],
    [
      'one word of it',
      { asks: [ask("Arjun's and your saga library", 'S1', 'the saga library')], examples },
      'asks.0.phrase:names_person',
    ],
    [
      'an example',
      {
        asks: [ask('the saga library you wrote', 'S1', 'the saga library')],
        examples: ['a note from Menon', 'a document'],
      },
      'examples.0:names_person',
    ],
    [
      'lower case',
      { asks: [ask('the saga library you wrote with arjun', 'S1', 'the saga library')], examples },
      'asks.0.phrase:names_person',
    ],
  ])('a draft naming the colleague in %s is rejected whole', (_, output, rule) => {
    const parsed = draftRequestRequest(items).schema.safeParse(output);
    expect(parsed.success ? [] : schemaRules(parsed.error.issues)).toContain(rule);
    expect(() => check(output)).toThrow(SchemaMismatch);
  });

  it('a one-word colleague ("with Omar") is refused too', () => {
    const text = 'Ran the release checks with Omar for two quarters.';
    const parsed = draftRequestRequest([{ id: 'item', kind: 'cv', text }]).schema.safeParse({
      asks: [ask('the release checks you ran with Omar', 'S1', 'the release checks')],
      examples,
    });
    expect(parsed.success ? [] : schemaRules(parsed.error.issues)).toContain('asks.0.phrase:names_person');
  });

  it('the same draft without the name passes', () => {
    expect(
      check({ asks: [ask('the saga library you wrote', 'S1', 'the saga library')], examples }).asks[0]?.phrase,
    ).toBe('the saga library you wrote');
  });
});

/** A risk naming one competency and citing its facts line (AIV-P1-270's cases). */
const risk = (name: string) => ({
  text: `${name} is a claim with nothing to inspect.`,
  citations: [{ sourceId: 'S1', quote: `${name}, ` }],
});

// AIV-P1-173 "No guard is loosened": the rules seen on the 29 Nov dev dry run still reject an answer whole under the
// prompt versions that fixed them; nothing is trimmed or patched, so the caller shows its template or "Summary
// unavailable".
describe('No guard is loosened (AIV-P1-173)', () => {
  const items = ['Built the support assistant.', 'Led the OCR upgrade.', 'Cut the response time.'].map((text, i) => ({
    id: `item-${i}`,
    kind: 'cv' as const,
    text,
  }));
  const asks = [
    ask('the support assistant', 'S1', 'the support assistant'),
    ask('the OCR upgrade', 'S2', 'the OCR upgrade'),
    ask('the response time cut', 'S3', 'the response time'),
  ];
  const examples = ['a dashboard export', 'a document'];
  const draft = (output: object) =>
    checkOutput('evidence.draftRequest', JSON.stringify(output), draftRequestRequest(items).schema, items);
  const member = [
    {
      id: 'facts',
      kind: 'document' as const,
      text: 'Work meets the need on competencies holding 45% of the weight.\nRetrieval and evaluation, 45% of the weight, needs level 4: submitted work shows level 4, which meets the need.',
    },
    { id: 'repo-a', kind: 'repo' as const, text: 'retrieval-service: added hybrid retrieval' },
    { id: 'repo-b', kind: 'repo' as const, text: 'rag-eval: built the retrieval evaluation' },
    { id: 'cv', kind: 'cv' as const, text: 'Wrote the Python services.' },
  ];
  const card = (text: string, sourceId: string, quote: string, ...more: object[]) =>
    checkOutput(
      'decisions.summariseMember',
      JSON.stringify({
        strengths: [{ text, citations: [{ sourceId, quote }] }, ...more],
        risks: [],
        round1: null,
        recommendation: { action: 'hold', focus: null, citations: [{ sourceId: 'S1', quote: 'Work meets the need' }] },
      }),
      summariseMemberRequest(member).schema,
      member,
    );

  it('runs against the prompt versions that fixed the dry run', () => {
    expect(draftRequestRequest(items).promptVersion).toBe('evidence.draftRequest@4');
    expect(summariseMemberRequest(member).promptVersion).toBe('decisions.summariseMember@9');
  });

  // SAFETY: mutation check: removed the ask_count issue in draftRequestSchema -> the "2 asks" row failed
  // SAFETY: mutation check: removed the citation_not_item issue in draftRequestSchema -> the "S2 in the third ask" row failed
  // SAFETY: mutation check: removed the number_word refine in decisions.summariseMember.ts -> the "Both" row failed
  // SAFETY: mutation check: removed the not_backed issue in schemaFor -> the facts and CV rows failed
  // SAFETY: mutation check: removed unquoted_emphasis -> the unsupported intensity row accepted the card
  // SAFETY: mutation check: removed the too_many_strengths issue in schemaFor -> the two-strengths row accepted the card
  it.each<[string, () => unknown, string]>([
    [
      'writes two strengths where the facts back one competency',
      () =>
        card('Added hybrid retrieval.', 'S2', 'added hybrid retrieval', {
          text: 'Built the retrieval evaluation.',
          citations: [{ sourceId: 'S3', quote: 'built the retrieval evaluation' }],
        }),
      'strengths:too_many_strengths',
    ],
    [
      'adds unsupported intensity to a strength',
      () => card('Added extensive hybrid retrieval support.', 'S2', 'added hybrid retrieval'),
      'strengths.0:unquoted_emphasis',
    ],
    ['gives 2 asks for 3 request items', () => draft({ asks: asks.slice(0, 2), examples }), 'asks:ask_count'],
    [
      'cites item S2 in the third ask',
      () => draft({ asks: [asks[0], asks[1], ask('the OCR upgrade', 'S2', 'the OCR upgrade')], examples }),
      'asks.2.citations.0.sourceId:citation_not_item',
    ],
    [
      'writes "Both repositories show retrieval work"',
      () => card('Both repositories show retrieval work.', 'S2', 'added hybrid retrieval'),
      'strengths.0.text:number_word',
    ],
    [
      'writes a strength whose first citation is the facts source',
      () => card('Work meets the need.', 'S1', 'Work meets the need'),
      'strengths.0:not_backed',
    ],
    [
      'writes a strength whose first citation is the CV',
      () => card('Wrote the Python services.', 'S4', 'Wrote the Python services'),
      'strengths.0:not_backed',
    ],
  ])('Scenario: an answer that %s is rejected with its rule, never trimmed or patched', (_, check, rule) => {
    let thrown: unknown;
    try {
      check();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SchemaMismatch);
    expect((thrown as SchemaMismatch).rules).toContain(rule);
  });

  // AIV-P1-270: Huda Al Mansoori's shape: half of the weight met, a mandatory competency resting on a claim.
  describe('Scenario: A focus that skips the mandatory gap is rejected', () => {
    const facts = [
      'Work meets the need on competencies holding 70% of the weight. A mandatory competency is short of the need: Product judgement.',
      'Retrieval and evaluation, mandatory, 70% of the weight, needs level 4: submitted work shows level 4, which meets the need.',
      'Cost and reliability, 15% of the weight, needs level 2: a claim with nothing to inspect, level 4 if it holds.',
      'Product judgement, mandatory, 15% of the weight, needs level 3: a claim with nothing to inspect, level 3 if it holds.',
    ];
    const huda = [{ id: 'facts', kind: 'document' as const, text: facts.join('\n') }, ...member.slice(1)];
    const rules = (focus: string | null, sources = huda) => {
      const output = {
        strengths: [],
        risks: [risk('Cost and reliability'), risk('Product judgement')],
        round1: null,
        recommendation: { action: 'hold', focus, citations: [{ sourceId: 'S1', quote: 'Work meets the need' }] },
      };
      try {
        checkOutput(
          'decisions.summariseMember',
          JSON.stringify(output),
          summariseMemberRequest(sources).schema,
          sources,
        );
        return [];
      } catch (error) {
        return error instanceof SchemaMismatch ? error.rules : [String(error)];
      }
    };

    // SAFETY: mutation check: removed the mandatory_focus issue in schemaFor -> the first two expectations failed (accepted)
    it('a focus naming a desirable gap, or none, is refused; one naming the mandatory gap passes', () => {
      expect(rules('Cost and reliability')).toEqual(['recommendation.focus:mandatory_focus']);
      expect(rules(null)).toEqual(['recommendation.focus:mandatory_focus']);
      expect(rules('Product judgement')).toEqual([]);
      expect(rules('evidence of product judgement decisions')).toEqual([]);
    });

    it('with no mandatory competency short of the need, any focus or none stands', () => {
      const none = [
        {
          ...huda[0],
          id: 'facts',
          kind: 'document' as const,
          text: facts
            .join('\n')
            .replaceAll(', mandatory', '')
            .replace(/ A mandatory.*$/m, ''),
        },
        ...member.slice(1),
      ];
      expect(rules(null, none)).toEqual([]);
      expect(rules('Cost and reliability', none)).toEqual([]);
    });

    it('a mandatory line still names its competency for the other rules: a risk left out is a gap skipped', () => {
      const output = {
        strengths: [],
        risks: [risk('Cost and reliability')],
        round1: null,
        recommendation: {
          action: 'hold',
          focus: 'Product judgement',
          citations: [{ sourceId: 'S1', quote: 'Work meets the need' }],
        },
      };
      expect(() =>
        checkOutput('decisions.summariseMember', JSON.stringify(output), summariseMemberRequest(huda).schema, huda),
      ).toThrow(SchemaMismatch);
    });
  });
});

// AIV-P1-020: "What it rests on" is one short line; its figures are quoted, and it neither judges nor recommends.
describe('evidence.firstPass schema (AIV-P1-020)', () => {
  const sources = [
    { id: 'S1', kind: 'repo' as const, text: 'checkout-e2e: 148 of 171 test cases are authored by her.' },
  ];
  const firstPassRules = (text: string) => {
    const output = { restsOn: { text, citations: [{ sourceId: 'S1', quote: '148 of 171 test cases' }] } };
    try {
      checkOutput('evidence.firstPass', JSON.stringify(output), firstPassSchema, sources);
      return null;
    } catch (error) {
      return (error as SchemaMismatch).rules;
    }
  };

  // SAFETY: mutation check: removed missing_evidence_kind -> the line missing its claim citation was accepted
  // SAFETY: mutation check: removed claim_unlabelled -> the line presenting its claim as backed work was accepted
  it('requires separate citations for inspected work and a claim when both are present', () => {
    const mixed = [...sources, { id: 'claim', kind: 'cv' as const, text: 'Ran the suite in production.' }];
    const { schema } = firstPassRequest(
      {
        mustHaves: [
          { name: 'Testing', status: 'backed', sourceId: 'S1' },
          { name: 'Release automation', status: 'claim', sourceId: 'claim' },
        ],
      },
      mixed,
    );
    const text = 'Authored checkout tests. Production use is a claim.';
    const backed = { sourceId: 'S1', quote: '148 of 171 test cases' };
    const claim = { sourceId: 'S2', quote: 'Ran the suite in production' };
    const parse = (citations: (typeof backed)[], line = text) =>
      schema.safeParse({ restsOn: { text: line, citations } });
    expect(parse([backed]).success).toBe(false);
    expect(parse([claim]).success).toBe(false);
    expect(parse([backed, claim]).success).toBe(true);
    expect(parse([backed, claim], 'Authored checkout tests and ran the suite in production.').success).toBe(false);
  });

  it('keeps a short cited line whose figures its quote holds', () => {
    expect(firstPassRules("148 of 171 test cases are the candidate's.")).toBeNull();
  });

  it.each([
    ['restsOn:too_long', `${'word '.repeat(21)}148 of 171 test cases.`],
    ['restsOn:figure_not_quoted', "150 of 171 test cases are the candidate's."],
    ['restsOn:judgement', '148 of 171 test cases, verified.'],
    ['restsOn:judgement', 'Advance: 148 of 171 test cases.'],
  ])('refuses %s', (rule, text) => {
    expect(firstPassRules(text)).toContain(rule);
  });
});
