import { describe, expect, it } from 'vitest';
import { codeAnchorsOf, codeAnchorsSchema, validCodeAnchors, type CatalogueJobType } from './catalogue.ts';

// AIV-P1-190: code anchors on a job type's starter competency, checked at publish and resolved by competency name.
const anchors = { 1: ['Only checks a page loads'], 3: ['Asserts behaviour'], 5: ['Catches planted bugs'] };
const qa = (codeAnchors: Record<string, unknown>) =>
  ({
    key: 'qa_test_automation',
    label: { en: 'QA and test automation' },
    evidence: { en: 'Test suites' },
    starterCompetencies: ['Test automation design', 'Defect finding and reporting', 'CI and release quality', 'Risk'],
    codeAnchors,
    retired: false,
  }) as CatalogueJobType;

describe('The code anchors schema', () => {
  it('accepts at least one statement per level 1, 3 and 5', () => {
    expect(codeAnchorsSchema.safeParse(anchors).success).toBe(true);
  });

  it.each([
    ['have no level 5', { 1: anchors[1], 3: anchors[3] }],
    ['have an empty level 1 list', { ...anchors, 1: [] }],
    ['have a 260-character statement', { ...anchors, 3: ['x'.repeat(260)] }],
    ['have a blank statement', { ...anchors, 1: ['  '] }],
    ['have a level 2', { ...anchors, 2: ['Something'] }],
  ])('refuses anchors that %s', (_problem, value) => {
    expect(codeAnchorsSchema.safeParse(value).success).toBe(false);
    expect(validCodeAnchors([qa({ 'Test automation design': value })])).toBe(false);
  });

  it('refuses anchors on a name that is not one of the job type starters; none at all is valid', () => {
    expect(validCodeAnchors([qa({ 'Stakeholder communication': anchors })])).toBe(false);
    expect(validCodeAnchors([qa({ 'Test automation design': anchors })])).toBe(true);
    expect(validCodeAnchors([qa({})])).toBe(true);
  });
});

describe('Resolving a rubric competency to its anchors', () => {
  it('matches the starter by name, ignoring case and extra spaces', () => {
    expect(codeAnchorsOf(qa({ 'Test automation design': anchors }), ' test  automation Design')).toEqual(anchors);
  });

  it('a competency the recruiter named otherwise, or an unknown job type, resolves to none', () => {
    expect(codeAnchorsOf(qa({ 'Test automation design': anchors }), 'Stakeholder communication')).toBeNull();
    expect(codeAnchorsOf(undefined, 'Test automation design')).toBeNull();
  });
});
