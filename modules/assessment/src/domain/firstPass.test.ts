import { describe, expect, it } from 'vitest';
import type { EvidenceLink, RubricCompetency } from './assess.ts';
import { backedCount, mustHaves, nextStep, worthYourTime, type MustHave } from './firstPass.ts';

// AIV-P1-020: which must-haves a first pass counts as backed, and the suggested next step. Synthetic data only.
const mandatory = (id: string, weightPercent: number): RubricCompetency => ({
  id,
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
});
const link = (itemId: string, competencyId: string, more: Partial<EvidenceLink> = {}): EvidenceLink => ({
  itemId,
  competencyId,
  level: 4,
  strength: 'medium',
  provenance: 'submitted',
  ...more,
});
const statuses = (competencies: RubricCompetency[], links: EvidenceLink[]) =>
  mustHaves(competencies, links).map((m) => [m.competencyId, m.status]);

describe('mustHaves', () => {
  // SAFETY: mutation check: replaced `counts(link)` in `backs` with `true` -> this test failed (the claim was backed)
  it('Scenario: Claims count zero: a CV claim, however strong it sounds, never backs a must-have', () => {
    const rubric = [mandatory('c1', 50), mandatory('c2', 50)];
    const links = [
      link('cv-1', 'c1', { strength: 'strong', provenance: 'claim', level: 5 }),
      link('cv-2', 'c2', { strength: 'supporting', provenance: 'claim', level: 5 }),
    ];
    expect(statuses(rubric, links)).toEqual([
      ['c1', 'claim'],
      ['c2', 'claim'],
    ]);
    expect(backedCount(mustHaves(rubric, links))).toBe(0);
  });

  // SAFETY: mutation check: removed `link.strength !== 'supporting' &&` from `backs` -> this test failed
  it('Supporting evidence, even independently corroborated, does not back a must-have; Medium and Strong do', () => {
    const rubric = [mandatory('c1', 40), mandatory('c2', 30), mandatory('c3', 30)];
    const links = [
      link('ref', 'c1', { strength: 'supporting', provenance: 'corroborated' }),
      link('doc', 'c2', { strength: 'medium', provenance: 'submitted' }),
      link('repo', 'c3', { strength: 'strong', provenance: 'corroborated' }),
    ];
    expect(statuses(rubric, links)).toEqual([
      ['c1', 'claim'],
      ['c2', 'backed'],
      ['c3', 'backed'],
    ]);
  });

  it('work awaiting defence, contradicted work or a level of 0 backs nothing; a contradicted item is no claim either', () => {
    const rubric = [mandatory('c1', 40), mandatory('c2', 30), mandatory('c3', 30)];
    const links = [
      link('defend', 'c1', { provenance: 'awaiting-defence' }),
      link('contra', 'c2', { strength: 'strong', provenance: 'contradictory' }),
      link('zero', 'c3', { level: 0 }),
    ];
    expect(statuses(rubric, links)).toEqual([
      ['c1', 'claim'],
      ['c2', 'none'],
      ['c3', 'claim'],
    ]);
  });

  it('shows the three heaviest mandatory competencies, equal weights in rubric order, each with its items; desirable ones are not must-haves', () => {
    const rubric: RubricCompetency[] = [
      mandatory('light', 10),
      { ...mandatory('nice', 40), type: 'desirable' },
      mandatory('heavy', 30),
      mandatory('mid', 10),
      mandatory('also', 10),
    ];
    const shown = mustHaves(rubric, [
      link('w1', 'heavy'),
      link('w2', 'heavy'),
      link('cv', 'mid', { provenance: 'claim' }),
    ]);
    expect(shown).toEqual([
      { competencyId: 'heavy', status: 'backed', itemIds: ['w1', 'w2'] },
      { competencyId: 'light', status: 'none', itemIds: [] },
      { competencyId: 'mid', status: 'claim', itemIds: ['cv'] },
    ]);
  });
});

const must = (...status: MustHave['status'][]): MustHave[] =>
  status.map((s, i) => ({ competencyId: `c${i}`, status: s, itemIds: [] }));
const step = (m: MustHave[], more: Partial<Parameters<typeof nextStep>[0]> = {}) =>
  nextStep({ mustHaves: m, alreadySubmitted: false, qaJob: false, automationCode: false, ...more });

describe('nextStep', () => {
  it('every must-have backed, or all but one, assesses fully; fewer requests the evidence', () => {
    expect(step(must('backed', 'backed', 'backed'))).toBe('assess_fully');
    expect(step(must('backed', 'backed', 'claim'))).toBe('assess_fully');
    expect(step(must('backed', 'claim', 'claim'))).toBe('request_evidence');
    expect(step(must('claim', 'claim', 'none'))).toBe('request_evidence');
    expect(step(must('backed'))).toBe('assess_fully');
  });

  // SAFETY: mutation check: dropped `backed > 0 &&` from nextStep -> this test failed (assess_fully on nothing)
  it('a rubric with no mandatory competency backs nothing: request the evidence, never assess fully', () => {
    expect(step([])).toBe('request_evidence');
  });

  it('a QA job with no automation code to inspect asks for a work sample, whatever else is backed', () => {
    expect(step(must('backed', 'backed', 'claim'), { qaJob: true })).toBe('request_work_sample');
    expect(step(must('backed', 'backed', 'backed'), { qaJob: true, automationCode: true })).toBe('assess_fully');
    expect(step(must('backed', 'backed', 'claim'), { automationCode: false })).toBe('assess_fully');
  });

  it('an application already submitted to a client is checked before acting, before any other rule', () => {
    expect(step(must('backed', 'backed', 'backed'), { alreadySubmitted: true })).toBe('check_before_acting');
    expect(step(must('claim'), { alreadySubmitted: true, qaJob: true })).toBe('check_before_acting');
  });
});

describe('worthYourTime', () => {
  it('keeps first passes with at least 2 must-haves backed, most backed first, at most 20; nobody else is dropped from Everyone', () => {
    const rows = [
      ...Array.from({ length: 15 }, (_, i) => ({ id: `two-${i}`, backed: 2 })),
      { id: 'one', backed: 1 },
      { id: 'zero', backed: 0 },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `three-${i}`, backed: 3 })),
    ];
    const worth = worthYourTime(rows);
    expect(worth).toHaveLength(20);
    expect(worth.slice(0, 10).every((r) => r.backed === 3)).toBe(true);
    expect(worth.map((r) => r.id)).not.toContain('one');
    expect(worth.at(-1)).toEqual({ id: 'two-9', backed: 2 });
    expect(rows).toHaveLength(27);
  });
});
