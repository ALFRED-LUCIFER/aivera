import { describe, expect, it } from 'vitest';
import { heaviestTwo } from './apply.ts';

// AIV-P3-008: the form asks for links to the two competencies the job weighs most.
const c = (name: string, weightPercent: number) => ({ name, evidenceExpected: `${name} evidence`, weightPercent });

describe('heaviestTwo', () => {
  it('Scenario Outline: the work section asks for the two heaviest competencies, in weight order', () => {
    const rubric = [
      c('Python service engineering', 15),
      c('LLM systems in production', 25),
      c('Clear technical writing', 10),
      c('Retrieval and evaluation', 20),
    ];
    expect(heaviestTwo(rubric)).toEqual([
      { name: 'LLM systems in production', evidenceExpected: 'LLM systems in production evidence' },
      { name: 'Retrieval and evaluation', evidenceExpected: 'Retrieval and evaluation evidence' },
    ]);
  });

  it('returns no weight, and keeps the rubric order between equal weights', () => {
    const picked = heaviestTwo([c('A', 20), c('B', 20), c('C', 20)]);
    expect(picked.map((p) => p.name)).toEqual(['A', 'B']);
    expect(JSON.stringify(picked)).not.toContain('weight');
  });

  it('gives what there is for a rubric with fewer than two competencies', () => {
    expect(heaviestTwo([c('A', 100)])).toHaveLength(1);
    expect(heaviestTwo([])).toEqual([]);
  });
});
