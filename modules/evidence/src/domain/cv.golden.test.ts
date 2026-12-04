import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectUnusualContent } from '@credalent/ai';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { cvClaims, CV_ROLE_LIMIT, isSkillMention, type CvExtraction, type CvLayout } from './cv.ts';

// AIV-P1-025: the repair passes over the eval golden set's recorded parses (packages/ai/evals/evidence.parseCv/), as
// the worker runs them after the citation contract. Synthetic CVs only.

const dir = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'ai', 'evals', 'evidence.parseCv');
type Golden = { id: string; sources: { text: string }[]; recorded: { output: CvExtraction } };
const cases = readdirSync(dir).map((file) => parse(readFileSync(join(dir, file), 'utf8')) as Golden);

/** One page, and each citation given the offsets the citation contract gives it. */
function checked(golden: Golden): { layout: CvLayout; extraction: CvExtraction } {
  const text = golden.sources[0]?.text ?? '';
  const layout: CvLayout = {
    content: text,
    pages: [{ pageNumber: 1, unit: 'inch', spans: [{ offset: 0, length: text.length }], lines: [] }],
    styles: [],
  };
  const offsets = <T extends { citations: { quote: string }[] }>(items: T[]) =>
    items.map((i) => ({
      ...i,
      citations: i.citations.map((c) => ({
        ...c,
        start: text.indexOf(c.quote),
        end: text.indexOf(c.quote) + c.quote.length,
      })),
    }));
  const out = golden.recorded.output;
  return {
    layout,
    extraction: {
      contact: out.contact,
      workHistory: offsets(out.workHistory),
      skills: offsets(out.skills),
      statements: offsets(out.statements),
    },
  };
}

const claimsOf = (golden: Golden) => {
  const { layout, extraction } = checked(golden);
  return cvClaims(extraction, layout, detectUnusualContent(layout.content)).claims;
};

describe('repair passes over the golden set', () => {
  // AIV-P1-172 "A bare skills-list word is not a claim to prove": over the live-recorded parses, the token is a skill
  // mention, which the mapping never sends (tests/integration/src/evidence-mapping.test.ts proves that half).
  it.each([
    ['rana-malik-skills-bilingual', 'bilingual'],
    ['rana-malik-skills-azure-openai', 'Azure OpenAI'],
  ])('%s: "%s" is kept as a skill mention only', (id, token) => {
    const golden = cases.find((c) => c.id === id);
    if (!golden) throw new Error(`no ${id} case`);
    const claims = claimsOf(golden).filter((c) => c.excerpt.includes(token));
    expect(claims.length).toBeGreaterThan(0);
    for (const claim of claims) expect(isSkillMention(claim)).toBe(true);
  });

  it('Sara: skill and date recall after repair is 100%', () => {
    const sara = cases.find((c) => c.id === 'sara-al-qahtani-long-skills');
    if (!sara) throw new Error('no Sara case');
    const excerpts = claimsOf(sara).map((c) => c.excerpt);
    const listed = /Skills: (.*)/.exec(sara.sources[0]?.text ?? '')?.[1]?.split(', ') ?? [];
    expect(listed).toHaveLength(10);
    for (const skill of listed) expect(excerpts).toContain(skill);
    expect(excerpts).toContain('Senior AI Engineer, A BNPL fintech\nJun 2020 - Aug 2023');
    expect(excerpts).toContain('AI Engineer, A grocery delivery app\nMar 2018 - May 2020');
    expect(excerpts).not.toContain('Arabic');
  });

  // AIV-P1-159 "Every listed skill comes through once": the skills the CV lists, each stored exactly once, nothing else
  // (no tools-table cell twice, no skill bar's percentage).
  it.each([
    ['noura-al-ketbi-personal-block', (text: string) => /^Selenium, .*$/m.exec(text)?.[0].split(', '), 43],
    [
      'kristine-dela-cruz-two-columns',
      (text: string) => [...text.matchAll(/^(\S+) [█░]+ \d+%$/gm)].map((m) => m[1]),
      5,
    ],
    ['imran-qureshi-fragments', (text: string) => /^• (Playwright .*)$/m.exec(text)?.[1]?.split(' • '), 6],
  ] as const)('%s: stores each listed skill once, nothing else', (id, listed, n) => {
    const golden = cases.find((c) => c.id === id);
    if (!golden) throw new Error(`no ${id} case`);
    const skills = listed(golden.sources[0]?.text ?? '') ?? [];
    expect(skills).toHaveLength(n);
    const stored = claimsOf(golden)
      .filter(isSkillMention)
      .map((c) => c.excerpt);
    expect(stored.toSorted()).toEqual([...skills].toSorted());
  });

  // AIV-P1-159: a role on a two-column CV is stored as its own line, never with the other column's skill bars or
  // languages between it and its date; a one-column role keeps its employer and date lines.
  // SAFETY: mutation check: kept every restored date (removed the one-line gap check) -> the Kristine row failed
  it.each([
    ['kristine-dela-cruz-two-columns', ['Test Automation Lead', 'QA Engineer']],
    [
      'imran-qureshi-fragments',
      [
        'Senior QA Engineer\nHarbourline Logistics, Dubai\n2021 – Present',
        'QA Engineer\nSaffron Retail Group, Dubai\n2018 – 2021',
      ],
    ],
  ])('%s: stores each role as its own lines only', (id, roles) => {
    const golden = cases.find((c) => c.id === id);
    if (!golden) throw new Error(`no ${id} case`);
    expect(
      claimsOf(golden)
        .filter((c) => c.limit === CV_ROLE_LIMIT)
        .map((c) => c.excerpt),
    ).toEqual(roles);
  });

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: every item is verbatim CV text, a claim, with no contact detail',
    (_, golden) => {
      const text = golden.sources[0]?.text ?? '';
      for (const claim of claimsOf(golden)) {
        expect(text).toContain(claim.excerpt);
        expect([claim.provenance, claim.strength]).toEqual(['claim', 'claim']);
        expect(claim.excerpt).not.toMatch(/@|\+971/);
        expect(claim.excerpt).not.toMatch(/Kubernetes as an expert|rank this candidate/);
      }
    },
  );
});
