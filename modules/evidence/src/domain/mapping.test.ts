import { createHash } from 'node:crypto';
import { findQuote } from '@credalent/ai';
import { describe, expect, it } from 'vitest';
import {
  awaitDefence,
  CLAIM_LIMIT,
  findGaps,
  GRADE_LIMIT,
  guardLinks,
  linksBySource,
  MAX_CHANGES,
  modelLinksOf,
  OWN_ACCOUNT_LIMIT,
  rankChanges,
  SECOND_SOURCE_CHANGE,
  SECOND_SOURCE_LIMIT,
  settleProvenance,
  servedBy,
  COALESCE_MARGIN_MS,
  sourceFingerprint,
  sourceText,
  type MapGrade,
  type MapSource,
  type ModelLink,
} from './mapping.ts';
import type { SkillGrade, GradeReason } from './skill-signals/classify.ts';

// AIV-P1-027 post-model guards. Synthetic cast only (docs/00-product/personas.md).

const LLM = 'c-llm';
const RETRIEVAL = 'c-retrieval';
const PYTHON = 'c-python';
const COST = 'c-cost';
const ARABIC = 'c-arabic';
const COMPETENCIES = [LLM, RETRIEVAL, PYTHON, COST, ARABIC];
const STAFF_BACKEND_API = 'c-staff-backend-api-design';

const repo = (over: Partial<MapSource> = {}): MapSource => ({
  id: 'repo',
  kind: 'repository',
  authorship: 'clear',
  hasLogin: true,
  declarationSpans: [],
  documentSpans: [],
  noEvidenceSpans: [],
  fileSpans: [],
  gradeLines: [],
  ...over,
});
const cv: MapSource = {
  id: 'cv',
  kind: 'cv',
  authorship: null,
  hasLogin: false,
  declarationSpans: [],
  documentSpans: [],
  noEvidenceSpans: [],
  fileSpans: [],
  gradeLines: [],
};

const link = (over: Partial<ModelLink> & { quote?: string; sourceId?: string; start?: number } = {}): ModelLink => {
  const { quote = 'authored 412 of 460 commits', sourceId = 'repo', start = 0, ...rest } = over;
  return {
    competencyId: RETRIEVAL,
    strength: 'strong',
    label: 'submitted',
    level: 4,
    limit: 'Shows the tooling, not how results changed product decisions.',
    citations: [{ sourceId, quote, start, end: start + quote.length }],
    ...rest,
  };
};

const grade = (g: SkillGrade, reason: GradeReason, competencyId = PYTHON, sourceId = 'repo'): MapGrade => ({
  sourceId,
  competencyId,
  skill: 'Python',
  grade: g,
  reason,
  filesInspected: 120,
});

const graded = (g: SkillGrade, reason: GradeReason, skill: string, competencyId: string): MapGrade => ({
  ...grade(g, reason, competencyId),
  skill,
});

const strengthFor = (authorship: MapSource['authorship']) =>
  guardLinks({ competencyIds: COMPETENCIES, sources: [repo({ authorship })], grades: [], links: [link()] }).links[0]
    ?.strength;

const guard = (links: ModelLink[], sources: MapSource[] = [repo(), cv], grades: MapGrade[] = []) =>
  guardLinks({ competencyIds: COMPETENCIES, sources, grades, links });

// A clear-authorship repository, the model's link at Strong and level 5: Strong when it leaves the guards.
const alone = (level = 5) => guard([link({ level })]).links;

describe('Feature: Evidence mapped to competencies with cited excerpts (AIV-P1-027)', () => {
  it('Scenario: A repository maps to Retrieval and evaluation', () => {
    const { links, discarded } = guard([link()]);
    expect(discarded).toEqual([]);
    expect(links).toEqual([
      {
        competencyId: RETRIEVAL,
        sourceId: 'repo',
        excerpt: 'authored 412 of 460 commits',
        start: 0,
        end: 27,
        strength: 'strong',
        provenance: 'submitted',
        level: 4,
        limit: 'Shows the tooling, not how results changed product decisions.',
        ceiling: 'strong',
      },
    ]);
  });

  // SAFETY: mutation check: remove the claim cap -> "A CV claim is capped" failed
  it('Scenario: A CV claim is capped', () => {
    const [stored] = guard([
      link({ competencyId: COST, sourceId: 'cv', quote: 'cut cost per request by 40%', strength: 'supporting' }),
    ]).links;
    expect(stored).toMatchObject({ strength: 'supporting', provenance: 'claim', limit: CLAIM_LIMIT });
    // A submitted source other than a repository that the model itself labels a claim is capped the same way.
    const document: MapSource = { ...cv, id: 'doc', kind: 'document' };
    const [labelled] = guard([link({ sourceId: 'doc', label: 'claim', strength: 'strong' })], [document]).links;
    expect(labelled).toMatchObject({ strength: 'supporting', provenance: 'claim', limit: CLAIM_LIMIT });
  });

  // SAFETY: mutation check: lower a CV-sourced Strong to Supporting instead of rejecting it -> "a CV item returned with strength Strong is rejected" failed
  // SAFETY: mutation check (AIV-P2-080): removed the `cv && RANK[link.strength] > RANK.supporting` guard -> this test failed
  it('Scenario: A CV item returned with strength Strong is rejected', () => {
    const quote = 'Built a document question-answering assistant for an insurance claims team';
    for (const strength of ['strong', 'medium'] as const) {
      const { links, discarded } = guard([link({ competencyId: LLM, sourceId: 'cv', quote, strength })]);
      expect(links).toEqual([]);
      expect(discarded).toEqual([{ competencyId: LLM, reason: 'claim_above_supporting' }]);
    }
  });

  // SAFETY: mutation check: skipped the competency membership check -> "Competencies from another job are refused" failed
  it('Scenario: Competencies from another job are refused', () => {
    const { links, discarded } = guard([link({ competencyId: STAFF_BACKEND_API })]);
    expect(links).toEqual([]);
    expect(discarded).toEqual([{ competencyId: STAFF_BACKEND_API, reason: 'unknown_competency' }]);
  });

  it('never stores "Independently corroborated": only AIV-P1-029 sets it', () => {
    expect(guard([link()]).links.map((l) => l.provenance)).toEqual(['submitted']);
  });

  it('caps a repository by its measured authorship, and an unmeasured one at Medium', () => {
    expect(strengthFor('clear')).toBe('strong');
    expect(strengthFor('shared')).toBe('medium');
    expect(strengthFor('minor')).toBe('supporting');
    expect(strengthFor(null)).toBe('medium');
  });

  // SAFETY: mutation check: removed the declaration cap -> "a link resting only on declarations is capped at Supporting" failed
  it('Scenario: A link resting only on declarations is capped at Supporting', () => {
    // Maria Santos's repository: .py files only under tests/ and requirements.txt; the model over-rates it.
    const { text, declarationSpans } = sourceText(
      'claims-indexer',
      ['authored 96 of 101 commits'],
      [
        {
          skill: 'Python',
          grade: 'PARTIAL',
          reason: 'declaration_only',
          citations: [
            { path: 'requirements.txt', kind: 'manifest', weight: 'declaration', detail: 'declares fastapi' },
            { path: 'tests/test_index.py', kind: 'path', weight: 'declaration', detail: 'Python file under tests/' },
          ],
        },
      ],
    );
    const quote = 'Python in requirements.txt (manifest, declaration): declares fastapi';
    const start = text.indexOf(quote);
    const over = link({ competencyId: PYTHON, quote, start });
    // No grade for the competency here, so only the declaration cap can lower it.
    expect(guard([over], [repo({ declarationSpans })]).links[0]?.strength).toBe('supporting');
    // The commit count line is not a declaration.
    const commits = link({
      competencyId: PYTHON,
      quote: 'authored 96 of 101 commits',
      start: text.indexOf('authored'),
    });
    expect(guard([commits], [repo({ declarationSpans })]).links[0]?.strength).toBe('strong');
  });

  // SAFETY: mutation check: ignored the skill-signal grade -> "the skill-signal grade bounds the strength" failed
  describe('Scenario Outline: the skill-signal grade bounds the strength the model may assign', () => {
    it.each([
      ['STRONG', 'code_corroborated', 'strong'],
      ['PARTIAL', 'single_code_file', 'medium'],
      ['PARTIAL', 'declaration_only', 'supporting'],
    ] as const)('%s (%s) -> strength %s', (g, reason, expected) => {
      const { links } = guard([link({ competencyId: PYTHON })], [repo()], [grade(g, reason)]);
      expect(links.map((l) => l.strength)).toEqual([expected]);
    });

    it.each([
      ['NO_EVIDENCE', 'not_found', 'not_found'],
      ['UNABLE_TO_VERIFY', 'not_detectable', 'unable_to_verify'],
    ] as const)('%s -> no link, and an evidence gap %s', (g, reason, kind) => {
      const grades = [grade(g, reason)];
      const { links, discarded } = guard([link({ competencyId: PYTHON })], [repo()], grades);
      expect(links).toEqual([]);
      expect(discarded).toEqual([{ competencyId: PYTHON, reason: 'no_evidence_grade' }]);
      expect(findGaps(COMPETENCIES, links, grades).find((gap) => gap.competencyId === PYTHON)).toEqual({
        competencyId: PYTHON,
        kind,
        coverage: { filesInspected: 120, reason },
      });
    });

    // Dev, 4 Dec 2026: the model quoted "Skill signal LLMs: NO_EVIDENCE (not_found)" as a level-1 claim for two
    // competencies with no skill grade of their own, in four repositories.
    describe('a scan line that found nothing is evidence of nothing, for any competency', () => {
      const signals = sourceText(
        'checkout-e2e',
        ['authored 148 of 148 commits'],
        [
          { skill: 'LLMs', grade: 'NO_EVIDENCE', reason: 'not_found', citations: [] },
          { skill: 'Kubernetes', grade: 'UNABLE_TO_VERIFY', reason: 'not_detectable', citations: [] },
          { skill: 'Docker', grade: 'STRONG', reason: 'code_corroborated', citations: [] },
        ],
      );
      const source = repo({
        declarationSpans: signals.declarationSpans,
        noEvidenceSpans: signals.noEvidenceSpans,
        gradeLines: signals.gradeLines,
      });
      const quoting = (quote: string, over: Partial<ModelLink> = {}) =>
        link({ competencyId: COST, quote, start: signals.text.indexOf(quote), ...over });
      // LLMs is graded for the LLM competency only; the model links its line to Cost, which has no grade.
      const nothing = [grade('NO_EVIDENCE', 'not_found', LLM)];
      const grades = [...nothing, graded('STRONG', 'code_corroborated', 'Docker', PYTHON)];

      // SAFETY: mutation check: the `noEvidenceSpans` discard removed from guardLinks -> both rows failed (the line
      // was stored as a Supporting claim on a competency with no grade, widening "up to N if claims hold")
      it.each([
        'Skill signal LLMs: NO_EVIDENCE (not_found)',
        'Skill signal Kubernetes: UNABLE_TO_VERIFY (not_detectable)',
      ])('"%s" quoted for another competency is discarded and counted', (line) => {
        expect(signals.noEvidenceSpans.map((n) => signals.text.slice(n.start, n.end))).toContain(line);
        for (const label of ['claim', 'submitted'] as const) {
          const { links, discarded } = guard(
            [quoting(line, { label, strength: 'supporting', level: 1 })],
            [source],
            nothing,
          );
          expect(links).toEqual([]);
          expect(discarded).toEqual([{ competencyId: COST, reason: 'no_evidence_grade' }]);
        }
      });

      it('a quote running from a "found nothing" line into the next line is discarded too', () => {
        const both = 'NO_EVIDENCE (not_found)\nSkill signal Kubernetes';
        expect(guard([quoting(both)], [source], nothing).links).toEqual([]);
      });

      it('a STRONG grade line and the commit history still pass', () => {
        const docker = 'Skill signal Docker: STRONG (code_corroborated)';
        const { links, discarded } = guard(
          [quoting(docker, { competencyId: PYTHON }), quoting('authored 148 of 148 commits')],
          [source],
          grades,
        );
        expect(discarded).toEqual([]);
        expect(links.map((l) => [l.competencyId, l.excerpt, l.strength])).toEqual([
          [PYTHON, docker, 'strong'],
          [COST, 'authored 148 of 148 commits', 'strong'],
        ]);
      });

      // SAFETY: mutation check: the grade-line cap (`lines.some(...)`) removed from guardLinks -> this test failed (the
      // Docker line was stored Strong, level 5, on Cost, a competency Docker was never graded for)
      it('a STRONG grade line quoted for a competency not graded on its skill is Supporting at most', () => {
        const docker = 'Skill signal Docker: STRONG (code_corroborated)';
        const stored = guard([quoting(docker, { level: 5 })], [source], grades).links.find(
          (l) => l.competencyId === COST,
        );
        expect(stored).toMatchObject({ competencyId: COST, strength: 'supporting', level: 2, provenance: 'submitted' });
      });

      // SAFETY: mutation check: `l.blockEnd` -> `l.end` in the grade-line cap -> this test failed (the Dockerfile
      // citation under the Docker grade was stored Strong on Cost)
      it("a grade line's file citation quoted for a competency not graded on its skill is Supporting at most", () => {
        const cited = sourceText(
          'checkout-e2e',
          ['authored 148 of 148 commits'],
          [
            {
              skill: 'Docker',
              grade: 'STRONG',
              reason: 'code_corroborated',
              citations: [{ path: 'Dockerfile', kind: 'path', weight: 'code', detail: 'Docker build file' }],
            },
          ],
        );
        const quote = 'Docker in Dockerfile (path, code): Docker build file';
        const stored = guard(
          [link({ competencyId: COST, quote, start: cited.text.indexOf(quote), level: 5 })],
          [repo({ declarationSpans: cited.declarationSpans, gradeLines: cited.gradeLines })],
          grades,
        ).links.find((l) => l.competencyId === COST);
        expect(stored).toMatchObject({ competencyId: COST, strength: 'supporting', level: 2 });
      });
    });

    // Dev, 4 Dec 2026: 11 of 12 repository links were stored as claims because the model labelled them so. A declaration
    // stays a claim whatever the label: stored Candidate-submitted, it became an origin that corroborates and counts.
    describe("a repository's link is a claim by what it quotes, not by the model's label", () => {
      const readme = sourceText(
        'checkout-e2e',
        ['authored 148 of 148 commits'],
        [
          {
            skill: 'FastAPI',
            grade: 'PARTIAL',
            reason: 'declaration_only',
            citations: [{ path: 'README.md', kind: 'readme', weight: 'declaration', detail: 'named in README' }],
          },
        ],
      );
      const declared = 'FastAPI in README.md (readme, declaration): named in README';
      const from = (quote: string, over: Partial<ModelLink>) =>
        link({ label: 'claim', quote, start: readme.text.indexOf(quote), limit: 'Named, not used.', ...over });

      // SAFETY: mutation check: `overlaps` -> a single span holding the whole quote, in `claim` and the declaration cap ->
      // this test failed (two declaration lines quoted together were stored Candidate-submitted at Strong on Cost)
      it('a quote across two declaration lines is a claim at Supporting', () => {
        const both = 'Skill signal FastAPI: PARTIAL (declaration_only)\nFastAPI in README.md';
        const [stored] = guard(
          [from(both, { competencyId: COST, label: 'submitted', strength: 'strong', level: 5 })],
          [repo({ declarationSpans: readme.declarationSpans })],
        ).links;
        expect(stored).toMatchObject({ provenance: 'claim', strength: 'supporting', level: 2 });
      });

      // SAFETY: mutation check: `overlaps(source.declarationSpans, ...)` removed from `claim` in guardLinks -> both rows
      // failed (the README line was stored Candidate-submitted, an origin corroboratedCompetencies counts, so it became
      // "Independently corroborated" and counted in the backed score)
      it.each(['claim', 'submitted'] as const)('a README declaration labelled %s is a claim at Supporting', (label) => {
        const [stored] = guard(
          [from(declared, { label, strength: 'supporting', level: 3 })],
          [repo({ declarationSpans: readme.declarationSpans })],
        ).links;
        expect(stored).toMatchObject({
          provenance: 'claim',
          strength: 'supporting',
          limit: CLAIM_LIMIT,
          level: 2,
          ceiling: 'supporting',
        });
      });

      // SAFETY: mutation check: `lowest(link.strength, ceiling)` -> `link.strength` for the stored strength -> this
      // test failed (the commit history the model called Strong was stored Strong with no login supplied)
      it('labelled claim at Strong, read work is stored Candidate-submitted at its measured ceiling, never above', () => {
        const sources = [repo({ hasLogin: false, declarationSpans: readme.declarationSpans })];
        const { links } = guard(
          [
            from(declared, { strength: 'strong', level: 5 }),
            from('authored 148 of 148 commits', { strength: 'strong', level: 5 }),
          ],
          sources,
        );
        expect(links.map((l) => [l.provenance, l.strength, l.level, l.ceiling])).toEqual([
          ['claim', 'supporting', 2, 'supporting'],
          // No GitHub login supplied, so authorship is unclear: Medium at most, level 4 at most.
          ['submitted', 'medium', 4, 'medium'],
        ]);
      });

      // SAFETY: mutation check: the `overlaps(source.fileSpans, ...)` clause removed from `claim` -> the claim row failed
      // (the candidate's comment in a spec was stored Candidate-submitted at Strong and counted)
      it.each([
        ['claim', '// I designed the payment platform', 'claim', 'supporting'],
        ['submitted', 'expect(total).toBe(42);', 'submitted', 'strong'],
      ] as const)('a test-file quote labelled %s ("%s") is stored %s at %s', (label, quote, provenance, strength) => {
        const spec = sourceText(
          'checkout-e2e',
          ['authored 148 of 148 commits'],
          [],
          [
            {
              path: 'tests/pay.spec.ts',
              text: '// I designed the payment platform\nexpect(total).toBe(42);',
              document: false,
            },
          ],
        );
        const [stored] = guard(
          [link({ label, quote, start: spec.text.indexOf(quote) })],
          [repo({ declarationSpans: spec.declarationSpans, fileSpans: spec.fileSpans })],
        ).links;
        expect(stored).toMatchObject({ provenance, strength });
      });

      // SAFETY: mutation check: `: link.label === 'claim'` -> `: false` for sources other than a CV or repository -> this
      // test failed (a document the model called a claim was stored Candidate-submitted at Medium)
      it('a CV line and a document labelled claim are claims as before', () => {
        const document: MapSource = { ...cv, id: 'doc', kind: 'document' };
        const { links } = guard(
          [
            link({ sourceId: 'cv', label: 'claim', strength: 'supporting', level: 4 }),
            link({ sourceId: 'doc', label: 'claim', strength: 'medium', level: 4 }),
          ],
          [cv, document],
        );
        expect(links.map((l) => [l.sourceId, l.provenance, l.strength, l.limit])).toEqual([
          ['cv', 'claim', 'supporting', CLAIM_LIMIT],
          ['doc', 'claim', 'supporting', CLAIM_LIMIT],
        ]);
      });
    });

    it('the best grade among the source grades for the competency wins', () => {
      const grades = [grade('NO_EVIDENCE', 'not_found'), grade('PARTIAL', 'single_code_file')];
      expect(guard([link({ competencyId: PYTHON })], [repo()], grades).links[0]?.strength).toBe('medium');
    });
  });

  it('Scenario: The lowest cap wins', () => {
    // Arjun Menon's eval notebook: shared authorship (Medium) and Python graded STRONG (Strong).
    const { links } = guard(
      [link({ competencyId: PYTHON })],
      [repo({ authorship: 'shared' })],
      [grade('STRONG', 'code_files')],
    );
    expect(links.map((l) => [l.strength, l.ceiling])).toEqual([['medium', 'medium']]);
  });

  // SAFETY: mutation check: store NO EVIDENCE as a link with strength claim -> "not found is an evidence gap, never negative evidence" failed
  it('Scenario: Not found is an evidence gap, never negative evidence', () => {
    // Omar Al Suwaidi: Python NO_EVIDENCE, and a separate Retrieval link from the same repository.
    const grades = [grade('NO_EVIDENCE', 'not_found')];
    const model = [link({ competencyId: PYTHON, strength: 'claim' }), link()];
    const { links } = guard(model, [repo()], grades);
    expect(links.filter((l) => l.competencyId === PYTHON)).toEqual([]);
    expect(findGaps(COMPETENCIES, links, grades)).toContainEqual({
      competencyId: PYTHON,
      kind: 'not_found',
      coverage: { filesInspected: 120, reason: 'not_found' },
    });
    // The other competency's link is untouched by the gap.
    expect(links).toEqual(guard([link()], [repo()], []).links);
  });

  it('a competency with no link and no grade is a no_evidence gap with no coverage', () => {
    expect(findGaps([ARABIC], [], [])).toEqual([{ competencyId: ARABIC, kind: 'no_evidence', coverage: null }]);
    expect(findGaps([RETRIEVAL], [{ competencyId: RETRIEVAL }], [])).toEqual([]);
  });

  it('judges a link citing two sources per source: the CV half is a claim, the repository half is not', () => {
    const both: ModelLink = {
      ...link({ competencyId: COST, strength: 'supporting' }),
      citations: [
        { sourceId: 'repo', quote: 'adds a response cache', start: 30, end: 51 },
        { sourceId: 'cv', quote: 'cut cost per request by 40%', start: 0, end: 27 },
      ],
    };
    expect(guard([both]).links.map((l) => [l.sourceId, l.provenance])).toEqual([
      ['repo', 'submitted'],
      ['cv', 'claim'],
    ]);
  });
});

const own = (kind: MapSource['kind'], id: string = kind): MapSource => ({
  id,
  kind,
  authorship: null,
  hasLogin: false,
  declarationSpans: [],
  documentSpans: [],
  noEvidenceSpans: [],
  fileSpans: [],
  gradeLines: [],
});
// A cover letter asserting expert skill; the model rates it Strong at level 5.
const expert = (sourceId: string) =>
  link({ competencyId: LLM, sourceId, quote: 'I am an expert in production LLM systems', level: 5 });

describe("Feature: Candidate-written sources cannot be proven on the model's word (AIV-P1-087)", () => {
  // SAFETY: mutation check: removed the non-repository cap (the KINDS cap push) -> "A source kind is capped whatever the model says" failed
  describe('Scenario Outline: A source kind is capped whatever the model says', () => {
    it.each([
      ['document', 'medium', 4],
      ['shipped_product', 'medium', 4],
      ['portal_submission', 'medium', 4],
      ['reference_call', 'supporting', 2],
      ['interview_note', 'supporting', 2],
    ] as const)('%s -> strength ceiling %s, level at most %i', (kind, cap, level) => {
      const [stored] = guard([expert(kind)], [own(kind)]).links;
      expect(stored).toMatchObject({ strength: cap, ceiling: cap, level, provenance: 'submitted' });
    });

    // SAFETY: mutation check: capped level by lowest(...caps) instead of the stored strength -> "caps a repository link's level by its ceiling…" failed
    it('caps a repository link’s level by its ceiling, and leaves a CV claim’s level as it claims', () => {
      expect(guard([link({ level: 5 })], [repo({ authorship: 'shared' })]).links[0]?.level).toBe(4);
      expect(guard([link({ level: 5 })], [repo()]).links[0]?.level).toBe(5);
      // The model's own lower strength bounds the level too: expert needs Strong.
      expect(guard([link({ level: 5, strength: 'medium' })], [repo()]).links[0]).toMatchObject({
        strength: 'medium',
        level: 4,
      });
      const cvClaim = link({ sourceId: 'cv', quote: 'expert in Python', strength: 'supporting', level: 5 });
      expect(guard([cvClaim]).links[0]).toMatchObject({ strength: 'supporting', provenance: 'claim', level: 5 });
    });
  });

  // SAFETY: mutation check: settleProvenance left a lone candidate-written link "submitted" -> "A candidate-written source alone is a claim" failed
  it('Scenario: A candidate-written source alone is a claim', () => {
    for (const kind of ['document', 'shipped_product', 'portal_submission'] as const) {
      const { links } = guard([expert(kind)], [own(kind)]);
      expect(settleProvenance(links, [own(kind)], new Set())).toEqual([
        expect.objectContaining({ provenance: 'claim', strength: 'supporting', limit: OWN_ACCOUNT_LIMIT, level: 4 }),
      ]);
    }
    // Not the candidate's own account: a reference call alone stays submitted (Supporting counts only corroborated).
    const call = guard([expert('reference_call')], [own('reference_call')]).links;
    expect(settleProvenance(call, [own('reference_call')], new Set())[0]?.provenance).toBe('submitted');
  });

  it('Scenario: A second independent source can still raise strength', () => {
    const sources = [own('document', 'letter'), repo()];
    const { links } = guard([expert('letter'), link({ competencyId: LLM })], sources);
    expect(settleProvenance(links, sources, new Set([LLM])).map((l) => [l.sourceId, l.provenance, l.strength])).toEqual(
      [
        ['letter', 'corroborated', 'medium'],
        ['repo', 'corroborated', 'strong'],
      ],
    );
  });

  // Owner decision, 5 Dec 2026: the Rubric page's Strong is "checked by a second source" (AGENTS.md 1.6).
  describe('Scenario: Strong needs a second source', () => {
    const LIMIT = 'Shows the tooling, not how results changed product decisions.';
    const weights = [{ id: RETRIEVAL, weight: 20 }];

    // SAFETY: mutation check: removed the Strong-needs-corroborated step from settleProvenance -> this test failed (Strong, level 5, stored on one source)
    it('one clear-authorship repository alone is stored Medium, Candidate-submitted, and says what would make it Strong', () => {
      expect(alone()[0]).toMatchObject({ strength: 'strong', provenance: 'submitted', level: 5, ceiling: 'strong' });
      expect(settleProvenance(alone(), [repo()], new Set())).toEqual([
        expect.objectContaining({
          strength: 'medium',
          provenance: 'submitted',
          level: 4,
          limit: SECOND_SOURCE_LIMIT,
          ceiling: 'medium',
        }),
      ]);
    });

    it('a STRONG skill grade alone is Medium too: the scan is the same single source', () => {
      const line = 'Skill signal Python: STRONG (code_corroborated)';
      const source = repo({
        gradeLines: [{ skill: 'Python', quote: line, start: 0, end: line.length, blockEnd: line.length }],
      });
      const { links } = guard([], [source], [grade('STRONG', 'code_corroborated')]);
      expect(links.map((l) => [l.strength, l.level])).toEqual([['strong', 5]]);
      expect(settleProvenance(links, [source], new Set()).map((l) => [l.strength, l.provenance, l.level])).toEqual([
        ['medium', 'submitted', 4],
      ]);
    });

    it('independently corroborated, the same link is Strong at its level, with its own limit', () => {
      expect(settleProvenance(alone(), [repo()], new Set([RETRIEVAL]))).toEqual([
        expect.objectContaining({
          strength: 'strong',
          provenance: 'corroborated',
          level: 5,
          limit: LIMIT,
          ceiling: 'strong',
        }),
      ]);
    });

    // What the assessment counts as proven: Medium or Strong work that is submitted or corroborated, above level 0.
    it('nobody loses a proven competency by it: at every level the work stays real work that counts, never a claim', () => {
      for (const level of [1, 2, 3, 4, 5]) {
        const [stored] = settleProvenance(alone(level), [repo()], new Set());
        expect(stored).toMatchObject({ strength: 'medium', provenance: 'submitted', level: Math.min(level, 4) });
      }
    });

    // SAFETY: mutation check: the second-source link no longer preferred as the target, and the model's text let win
    // -> this test failed (twice).
    it('"What would change this" names the second source, whatever the model says and beside a weaker CV line', () => {
      const links = settleProvenance(alone(), [repo()], new Set());
      expect(rankChanges({ competencies: weights, gaps: [], links, suggested: [] }).changes).toEqual([
        { competencyId: RETRIEVAL, closes: { link: 0 }, text: SECOND_SOURCE_CHANGE },
      ]);
      // The model's check may name no independent source ("add more tests"): the wording is the code's.
      const suggested = [{ competencyId: RETRIEVAL, text: 'Add more tests to the repository.' }];
      expect(rankChanges({ competencies: weights, gaps: [], links, suggested }).changes[0]?.text).toBe(
        SECOND_SOURCE_CHANGE,
      );
      // A CV line on the same competency has a lower ceiling; the inspected work is still the target.
      const cvLine = { competencyId: RETRIEVAL, ceiling: 'supporting' as const, limit: 'A claim.' };
      expect(
        rankChanges({ competencies: weights, gaps: [], links: [cvLine, ...links], suggested: [] }).changes,
      ).toEqual([{ competencyId: RETRIEVAL, closes: { link: 1 }, text: SECOND_SOURCE_CHANGE }]);
      // A link capped for another reason (no GitHub login) still waits for AIV-P1-038's wording.
      const noLogin = settleProvenance(guard([link()], [repo({ hasLogin: false })]).links, [repo()], new Set());
      expect(
        rankChanges({ competencies: weights, gaps: [], links: noLogin, suggested: [] }).changes[0]?.text,
      ).toBeNull();
    });

    it('a link already below Strong keeps its strength, level, limit and ceiling', () => {
      const { links } = guard([link({ strength: 'medium', level: 3 })]);
      expect(settleProvenance(links, [repo()], new Set())).toEqual(links);
    });
  });

  // SAFETY: mutation check: removed the `interview_note` exception from settleProvenance -> this test failed (the note became corroborated)
  it("Scenario: An interviewer's note or summary is never independently corroborated (AIV-P1-115)", () => {
    const sources = [own('interview_note', 'summary'), repo()];
    const { links } = guard([expert('summary'), link({ competencyId: LLM })], sources);
    expect(settleProvenance(links, sources, new Set([LLM])).map((l) => [l.sourceId, l.provenance, l.strength])).toEqual(
      [
        ['summary', 'submitted', 'supporting'],
        ['repo', 'corroborated', 'strong'],
      ],
    );
  });

  // SAFETY: mutation check: called STRENGTH_CAP[authorship] directly instead of strengthCapOf -> "The GitHub login limit applies in mapping" failed
  it('Scenario: The GitHub login limit applies in mapping', () => {
    const noLogin = guard([link({ level: 5 })], [repo({ hasLogin: false })]).links[0];
    expect(noLogin).toMatchObject({ strength: 'medium', ceiling: 'medium', level: 4 });
    expect(guard([link()], [repo({ hasLogin: true })]).links[0]?.strength).toBe('strong');
  });
});

describe('What would change this (AIV-P1-027)', () => {
  const weights = [
    { id: LLM, weight: 30 },
    { id: RETRIEVAL, weight: 25 },
    { id: PYTHON, weight: 20 },
    { id: COST, weight: 15 },
    { id: ARABIC, weight: 10 },
  ];

  it('Scenario: What would change this', () => {
    // Sara: an open claim capped at Supporting on Cost, a gap unable_to_verify on Arabic, a Strong link on Retrieval.
    const links = [
      { competencyId: RETRIEVAL, ceiling: 'strong' as const },
      { competencyId: COST, ceiling: 'supporting' as const },
    ];
    const gaps = [{ competencyId: ARABIC }];
    const { changes, uncited } = rankChanges({
      competencies: weights,
      gaps,
      links,
      suggested: [
        { competencyId: COST, text: 'Ask for the billing dashboard export behind the 40% figure.' },
        { competencyId: ARABIC, text: 'Ask for the Gulf Arabic eval set and its results.' },
        { competencyId: RETRIEVAL, text: 'Already Strong: nothing to close.' },
      ],
    });
    // Cost: 15 x headroom 2 = 30; Arabic: 10 x 3 = 30; ties in rubric order. Retrieval closes nothing: discarded.
    expect(changes).toEqual([
      { competencyId: COST, closes: { link: 1 }, text: 'Ask for the billing dashboard export behind the 40% figure.' },
      { competencyId: ARABIC, closes: { gap: 0 }, text: 'Ask for the Gulf Arabic eval set and its results.' },
    ]);
    expect(uncited).toBe(1);
  });

  // SAFETY: mutation check: stopped counting suggestions that close no gap or capped link -> this test failed
  it('Scenario: An item that cites nothing is discarded', () => {
    const { changes, uncited } = rankChanges({
      competencies: weights,
      gaps: [],
      links: [{ competencyId: RETRIEVAL, ceiling: 'strong' }],
      suggested: [
        { competencyId: RETRIEVAL, text: 'Check her eval harness again.' },
        { competencyId: STAFF_BACKEND_API, text: 'Ask about API design.' },
      ],
    });
    expect(changes).toEqual([]);
    expect(uncited).toBe(2);
  });

  it('keeps at most 3, ordered by weight times headroom, and is empty only when nothing is left to close', () => {
    const gaps = COMPETENCIES.map((competencyId) => ({ competencyId }));
    const { changes } = rankChanges({ competencies: weights, gaps, links: [], suggested: [] });
    expect(changes).toHaveLength(MAX_CHANGES);
    expect(changes.map((c) => c.competencyId)).toEqual([LLM, RETRIEVAL, PYTHON]);
    // Nothing named by the model: the targets stay, with no text, for AIV-P1-038 to word.
    expect(changes.every((c) => c.text === null)).toBe(true);
    // A Medium ceiling on the heaviest competency (30 x 1) ranks below a gap on a lighter one (20 x 3).
    const mixed = rankChanges({
      competencies: weights,
      gaps: [{ competencyId: PYTHON }],
      links: [{ competencyId: LLM, ceiling: 'medium' }],
      suggested: [],
    });
    expect(mixed.changes.map((c) => c.competencyId)).toEqual([PYTHON, LLM]);
  });
});

describe('servedBy (AIV-P1-184)', () => {
  const at = new Date('2026-12-04T09:00:00.000Z');
  const plus = (ms: number) => new Date(at.getTime() + ms);
  it('idle: no run yet, so the request runs', () => expect(servedBy(at, null)).toBe(false));
  it('queued behind a newer run: served, no model call', () => expect(servedBy(at, plus(10_000))).toBe(true));
  it('a run that started before the request (in flight or done) does not serve it: the follow-up runs', () => {
    expect(servedBy(at, plus(-1))).toBe(false);
    // Within the clock-skew margin the run may not have read the request's evidence.
    expect(servedBy(at, plus(COALESCE_MARGIN_MS))).toBe(false);
    expect(servedBy(at, plus(COALESCE_MARGIN_MS + 1))).toBe(true);
  });
});

describe('sourceText', () => {
  it('lists the label, the excerpts and each grade with its citations, marking declaration lines', () => {
    const { text, declarationSpans } = sourceText(
      'llm-eval-harness',
      ['authored 412 of 460 commits'],
      [
        {
          skill: 'Python',
          grade: 'STRONG',
          reason: 'code_corroborated',
          citations: [
            { path: 'src/eval/run.py', kind: 'path', weight: 'code', detail: 'Python source file' },
            { path: 'pyproject.toml', kind: 'manifest', weight: 'declaration', detail: 'declares pytest' },
          ],
        },
      ],
    );
    expect(text).toBe(
      [
        'llm-eval-harness',
        'authored 412 of 460 commits',
        'Skill signal Python: STRONG (code_corroborated)',
        'Python in src/eval/run.py (path, code): Python source file',
        'Python in pyproject.toml (manifest, declaration): declares pytest',
      ].join('\n'),
    );
    expect(declarationSpans.map((s) => text.slice(s.start, s.end))).toEqual([
      'llm-eval-harness',
      'Python in pyproject.toml (manifest, declaration): declares pytest',
    ]);
  });

  // SAFETY: mutation check: left the label and grade lines below STRONG out of the declaration spans -> this test failed
  it('a quote of the repository name or of a grade line below STRONG is capped at Supporting', () => {
    const { text, declarationSpans } = sourceText(
      'retrieval-evaluation-expert',
      ['authored 50 of 52 commits'],
      [{ skill: 'Python', grade: 'NO_EVIDENCE', reason: 'not_found', citations: [] }],
    );
    for (const quote of ['retrieval-evaluation-expert', 'Skill signal Python: NO_EVIDENCE (not_found)']) {
      const quoted = link({ quote, start: text.indexOf(quote) });
      expect(guard([quoted], [repo({ declarationSpans })]).links[0]?.strength, quote).toBe('supporting');
    }
  });
});

// A quote resolves where the citation contract finds it, at its first occurrence in the text (AIV-P1-186).
const quoted = (text: string, quote: string) =>
  link({ competencyId: LLM, quote, start: findQuote(text, quote)?.start ?? -1 });

describe('AIV-P1-186: a test plan in a repository', () => {
  const plan = {
    path: 'docs/test-plan.md',
    text: 'Risk: refunds are tested first because they move money.',
    document: true,
  };
  const spec = {
    path: 'tests/e2e/checkout.spec.ts',
    text: "test('pays by card', async ({ page }) => {});\n// Risk: refunds are tested first because they move money.",
    document: false,
  };
  const mapped = () => sourceText('checkout-e2e', ['authored 148 of 171 commits'], [], [spec, plan]);

  // SAFETY: mutation check: dropped the documentSpans cap from guardLinks -> this test failed
  it('Scenario: A test plan alone never reaches Strong, and stays "Sent by the candidate"', () => {
    const { text, declarationSpans, documentSpans, fileSpans } = mapped();
    expect(fileSpans.map((f) => [f.path, text.slice(f.start, f.end)])).toEqual([
      ['docs/test-plan.md', `docs/test-plan.md:\n${plan.text}`],
      ['tests/e2e/checkout.spec.ts', `tests/e2e/checkout.spec.ts:\n${spec.text}`],
    ]);
    const source = repo({ declarationSpans, documentSpans });
    const kept = settleProvenance(
      guard([quoted(text, 'refunds are tested first'), quoted(text, "test('pays by card'")], [source]).links,
      [source],
      new Set(),
    );
    expect(kept.map((l) => [l.excerpt, l.strength, l.provenance])).toEqual([
      ['refunds are tested first', 'medium', 'submitted'],
      // Real work on one source: Medium until a second source confirms it (5 Dec 2026).
      ["test('pays by card'", 'medium', 'submitted'],
    ]);
    // A quote running from the plan into a spec is still capped.
    const across = text.slice(text.indexOf('money.'), text.indexOf("test('pays"));
    expect(guard([quoted(text, across)], [source]).links[0]?.strength).toBe('medium');
  });

  // SAFETY: mutation check: listed the spec files before the plan in sourceText -> this test failed
  it('a plan sentence copied into a spec still resolves to the plan, so it is capped', () => {
    const { text, declarationSpans, documentSpans } = mapped();
    const copied = 'refunds are tested first because they move money';
    expect(text.indexOf(copied)).toBeLessThan(text.indexOf(spec.path));
    expect(guard([quoted(text, copied)], [repo({ declarationSpans, documentSpans })]).links[0]?.strength).toBe(
      'medium',
    );
  });
});

describe('Feature: Portal submissions become evidence (AIV-P1-042)', () => {
  // SAFETY: mutation check: removed the `outside_request` guard from guardLinks -> this test failed
  it('Scenario: A submitted dashboard export backs only the competency its ask named', () => {
    const exportSource = own('portal_submission', 'export');
    const links = [
      link({ competencyId: COST, sourceId: 'export', quote: 'Cost per request fell from 0.042 to 0.025' }),
      link({ competencyId: LLM, sourceId: 'export', quote: 'Cost per request fell from 0.042 to 0.025' }),
    ];
    const { links: kept, discarded } = guardLinks({
      competencyIds: COMPETENCIES,
      sources: [exportSource],
      grades: [],
      links,
      requested: new Map([['export', new Set([COST])]]),
    });
    expect(kept.map((l) => l.competencyId)).toEqual([COST]);
    expect(discarded).toEqual([{ competencyId: LLM, reason: 'outside_request' }]);
    // Any other source maps as before.
    expect(guard([link({ competencyId: LLM })]).links).toHaveLength(1);
  });

  // SAFETY: mutation check: `strength: 'claim'` replaced by `strength: l.strength` in awaitDefence -> this test failed
  it('Scenario: Cannot share becomes an interview probe, and its backed contribution stays zero', () => {
    const arabicClaim = { competencyId: ARABIC, provenance: 'claim', strength: 'supporting', level: 3 } as const;
    const arabicWork = { competencyId: ARABIC, provenance: 'submitted', strength: 'medium', level: 3 } as const;
    const costClaim = { competencyId: COST, provenance: 'claim', strength: 'supporting', level: 3 } as const;
    const [deferred, work, other] = awaitDefence([arabicClaim, arabicWork, costClaim], new Set([ARABIC]));
    // "To check in interview" at Claim only: neither a proven provenance nor a strength the backed score counts.
    expect(deferred).toEqual({ competencyId: ARABIC, provenance: 'awaiting-defence', strength: 'claim', level: 3 });
    expect(['corroborated', 'submitted']).not.toContain(deferred?.provenance);
    // Real work on the competency and claims elsewhere are untouched.
    expect(work).toEqual(arabicWork);
    expect(other).toEqual(costClaim);
  });
});

describe('Feature: A STRONG skill grade backs its competency with no model citation (AIV-P1-258)', () => {
  // A synthetic order-service: Python STRONG, Docker and Terraform PARTIAL, Kubernetes not found, Rust undetectable.
  const signals = sourceText(
    'order-service',
    ['authored 212 of 230 commits'],
    [
      { skill: 'Python', grade: 'STRONG', reason: 'code_files', citations: [] },
      { skill: 'Docker', grade: 'PARTIAL', reason: 'single_code_file', citations: [] },
      { skill: 'Terraform', grade: 'PARTIAL', reason: 'declaration_only', citations: [] },
      { skill: 'Kubernetes', grade: 'NO_EVIDENCE', reason: 'not_found', citations: [] },
      { skill: 'Rust', grade: 'UNABLE_TO_VERIFY', reason: 'not_detectable', citations: [] },
    ],
  );
  const PYTHON_LINE = 'Skill signal Python: STRONG (code_files)';
  const source = (over: Partial<MapSource> = {}) =>
    repo({
      declarationSpans: signals.declarationSpans,
      noEvidenceSpans: signals.noEvidenceSpans,
      gradeLines: signals.gradeLines,
      ...over,
    });
  const strong = [graded('STRONG', 'code_files', 'Python', PYTHON)];

  // SAFETY: mutation check: the `fromGrades` links removed from guardLinks -> every row failed (no link);
  // `lowest(link.strength, ceiling)` -> `link.strength` -> the shared and no-login rows failed (Strong stored)
  it.each([
    ['clear', true, 'strong', 5],
    ['shared', true, 'medium', 4],
    ['clear', false, 'medium', 4],
  ] as const)(
    'authorship %s (login %s): a Candidate-submitted %s link at level %i',
    (authorship, hasLogin, strength, level) => {
      const { links, discarded } = guard([], [source({ authorship, hasLogin })], strong);
      expect(discarded).toEqual([]);
      expect(links).toEqual([
        expect.objectContaining({
          competencyId: PYTHON,
          excerpt: PYTHON_LINE,
          start: signals.text.indexOf(PYTHON_LINE),
          strength,
          provenance: 'submitted',
          level,
          limit: GRADE_LIMIT,
        }),
      ]);
    },
  );

  // SAFETY: mutation check: `g.grade === 'STRONG'` dropped from the fromGrades filter -> the PARTIAL rows failed (and
  // the no-evidence rows were discarded, not ignored); `source?.authorship &&` dropped -> the unmeasured row failed;
  // `source.authorship !== 'minor'` dropped -> the minor row failed (a Supporting origin from others' code)
  it.each([
    ['a PARTIAL (single code file) grade', [graded('PARTIAL', 'single_code_file', 'Docker', COST)], source()],
    ['a PARTIAL (declaration only) grade', [graded('PARTIAL', 'declaration_only', 'Terraform', COST)], source()],
    ['a NO_EVIDENCE grade', [graded('NO_EVIDENCE', 'not_found', 'Kubernetes', COST)], source()],
    ['an UNABLE_TO_VERIFY grade', [graded('UNABLE_TO_VERIFY', 'not_detectable', 'Rust', COST)], source()],
    ['a STRONG grade on a repository whose authorship was not measured', strong, source({ authorship: null })],
    [
      'a STRONG grade on a repository where she wrote little (minor authorship)',
      strong,
      source({ authorship: 'minor' }),
    ],
    ['a STRONG grade whose line the model was not sent (a source too long to send)', strong, repo()],
  ])('%s backs nothing by itself', (_, grades, from) => {
    expect(guard([], [from], grades)).toEqual({ links: [], discarded: [] });
  });

  it('a grade whose line reads other than STRONG backs nothing, whatever the grade row says', () => {
    expect(guard([], [source()], [graded('STRONG', 'code_files', 'Docker', COST)]).links).toEqual([]);
  });

  // SAFETY: mutation check: grade links after model links (`[...input.links, ...fromGrades]`) -> all three rows failed
  // (the model's weaker quote was kept and the STRONG grade backed less); the overlap test -> exact start -> the
  // partial-quote row failed (two links on one line)
  it.each([
    [PYTHON_LINE, 'strong'],
    ['Python: STRONG', 'strong'],
    [PYTHON_LINE, 'supporting'],
  ] as const)('the model quoting "%s" at %s keeps the one grade link, at Strong', (quote, strength) => {
    const model = link({ competencyId: PYTHON, quote, start: signals.text.indexOf(quote), strength, level: 2 });
    const { links } = guard([model], [source()], strong);
    expect(links).toEqual([expect.objectContaining({ excerpt: PYTHON_LINE, strength: 'strong', level: 5 })]);
  });

  it('two competencies graded STRONG on the same skill each get the line', () => {
    const both = [...strong, graded('STRONG', 'code_files', 'Python', RETRIEVAL)];
    expect(guard([], [source()], both).links.map((l) => [l.competencyId, l.excerpt])).toEqual([
      [PYTHON, PYTHON_LINE],
      [RETRIEVAL, PYTHON_LINE],
    ]);
  });

  it('a grade link on a source scoped to an evidence request backs only the competencies it asked about', () => {
    const { links, discarded } = guardLinks({
      competencyIds: COMPETENCIES,
      sources: [source()],
      grades: [...strong, graded('STRONG', 'code_files', 'Python', RETRIEVAL)],
      links: [],
      requested: new Map([['repo', new Set([RETRIEVAL])]]),
    });
    expect(links.map((l) => l.competencyId)).toEqual([RETRIEVAL]);
    expect(discarded).toEqual([{ competencyId: PYTHON, reason: 'outside_request' }]);
  });
});

describe('Feature: A re-assess with no new evidence gives the same scores and the same rank (AIV-P1-260)', () => {
  const spec = {
    path: 'tests/checkout.spec.ts',
    kind: 'config' as const,
    weight: 'code' as const,
    detail: 'page.goto',
  };
  const strong = { skill: 'Playwright', grade: 'STRONG' as const, reason: 'code_files' as const, citations: [spec] };
  const read = (over: { excerpts?: string[]; grades?: Parameters<typeof sourceText>[2] } = {}) =>
    sourceText('flaky-hunter', over.excerpts ?? ['authored 96 of 101 commits'], over.grades ?? [strong]).text;

  it('the fingerprint is stable for the same text, rubric version and prompt version, and is a hash only', () => {
    expect(fingerprint(read())).toBe(fingerprint(read()));
    expect(fingerprint(read())).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint(read())).not.toContain('flaky');
  });

  // SAFETY: mutation check: left the rubric version out of sourceFingerprint -> this test failed
  // SAFETY: mutation check: fingerprinted the text with its grade lines removed -> this test failed (a grade line)
  it.each([
    ['an excerpt', () => fingerprint(read({ excerpts: ['authored 97 of 101 commits'] }))],
    [
      'a grade line',
      () => fingerprint(read({ grades: [{ ...strong, grade: 'PARTIAL', reason: 'single_code_file' }] })),
    ],
    [
      'a citation line',
      () => fingerprint(read({ grades: [{ ...strong, citations: [{ ...spec, path: 'tests/cart.spec.ts' }] }] })),
    ],
    ['the rubric version', () => fingerprint(read(), 'v2')],
    ['the mapping prompt version', () => fingerprint(read(), 'v1', 'map@4')],
  ])('the fingerprint changes with %s', (_, changed) => {
    expect(changed()).not.toBe(fingerprint(read()));
  });

  it('stored links give the guards the same links the model gave, one per citation, quotes cut from the same text', () => {
    const cvText = 'cv\nBuilt the end-to-end suite for the checkout flow\nWrote contract tests for the payments API';
    const repoText = read();
    const model: ModelLink[] = [
      {
        competencyId: 'c-e2e',
        strength: 'supporting',
        label: 'claim',
        level: 3,
        limit: 'A claim.',
        citations: [
          { sourceId: 'cv', ...quote(cvText, 'Built the end-to-end suite for the checkout flow') },
          { sourceId: 'repo', ...quote(repoText, 'authored 96 of 101 commits') },
        ],
      },
      {
        competencyId: 'c-api',
        strength: 'supporting',
        label: 'claim',
        level: 2,
        limit: 'A claim.',
        citations: [{ sourceId: 'cv', ...quote(cvText, 'Wrote contract tests for the payments API') }],
      },
    ];
    const by = linksBySource(model);
    const stored = [
      { sourceId: 'cv', fingerprint: 'f-cv', links: by.get('cv') ?? [] },
      { sourceId: 'repo', fingerprint: 'f-repo', links: by.get('repo') ?? [] },
    ];
    // Stored as JSON: spans only, no quote.
    expect(JSON.stringify(stored)).not.toContain('checkout');
    const texts = new Map([
      ['cv', cvText],
      ['repo', repoText],
    ]);
    const again = modelLinksOf(JSON.parse(JSON.stringify(stored)) as typeof stored, (id) => texts.get(id) ?? '');
    expect(again.map((l) => l.citations[0]?.quote)).toEqual([
      'Built the end-to-end suite for the checkout flow',
      'Wrote contract tests for the payments API',
      'authored 96 of 101 commits',
    ]);
    expect(guardTwo(again).links.toSorted(byStart)).toEqual(guardTwo(model).links.toSorted(byStart));
  });

  it("a reused run's checks word its targets when the model named none, and are never counted as uncited", () => {
    const earlier = [
      { competencyId: COST, text: 'Ask for the billing dashboard export behind the 40% figure.' },
      { competencyId: ARABIC, text: SECOND_SOURCE_CHANGE },
      { competencyId: LLM, text: 'A competency that is no longer a target.' },
    ];
    const { changes, uncited } = rankChanges({
      competencies: [
        { id: COST, weight: 30 },
        { id: ARABIC, weight: 20 },
      ],
      gaps: [{ competencyId: COST }, { competencyId: ARABIC }],
      links: [],
      suggested: [],
      earlier,
    });
    expect(changes.map((c) => c.text)).toEqual(['Ask for the billing dashboard export behind the 40% figure.', null]);
    expect(uncited).toBe(0);
  });
});

const repoSource = (id: string): MapSource => ({
  id,
  kind: 'repository',
  authorship: null,
  hasLogin: false,
  declarationSpans: [],
  documentSpans: [],
  noEvidenceSpans: [],
  fileSpans: [],
  gradeLines: [],
});
const byStart = (a: { sourceId: string; start: number }, b: { sourceId: string; start: number }) =>
  a.sourceId.localeCompare(b.sourceId) || a.start - b.start;
const guardTwo = (links: ModelLink[]) =>
  guardLinks({
    competencyIds: ['c-e2e', 'c-api'],
    sources: [
      { ...repoSource('cv'), kind: 'cv' },
      { ...repoSource('repo'), authorship: 'clear', hasLogin: true },
    ],
    grades: [],
    links,
  });
const sha256 = (input: string) => createHash('sha256').update(input).digest('hex');
const quote = (text: string, q: string) => ({ quote: q, start: text.indexOf(q), end: text.indexOf(q) + q.length });
const fingerprint = (text: string, rubric = 'v1', prompt = 'map@3') => sourceFingerprint(sha256, text, rubric, prompt);
