import { describe, expect, it } from 'vitest';
import { parseCvAnswerCounts, parseCvCountingProvider, type ParseCvCounts } from './answerCounts.ts';
import { createAiClient, memoryTokenBudget } from './client.ts';
import { parseCvRequest } from './prompts/evidence.parseCv.ts';
import { fakeProvider } from './providers.ts';

// AIV-P1-252: the counts-only hook of `cv:counts`. Synthetic CV text only.

const cite = (quote: string) => [{ sourceId: 'S1', quote }];

describe('parseCvAnswerCounts', () => {
  it('counts each list, roles with dates among the roles, and nothing that is not a list', () => {
    const answer = {
      workHistory: [
        { role: 'QA Engineer', dates: { text: 'Jan 2018 – Feb 2022' } },
        { role: 'Tester', dates: null },
      ],
      skills: [{ skill: 'Playwright' }, { skill: 'k6' }, { skill: 'Postman' }],
      statements: 'not a list',
    };
    expect(parseCvAnswerCounts(JSON.stringify(answer))).toEqual({ skills: 3, roles: 2, dated: 1, statements: null });
    expect(parseCvAnswerCounts('not json')).toBeNull();
    expect(parseCvAnswerCounts('null')).toBeNull();
  });

  it('hands the answer counts to the caller before the citation check drops an element', async () => {
    const cv = 'Maria Santos\nSkills: Playwright, k6\nQA Engineer\nJan 2018 – Feb 2022';
    const completion = JSON.stringify({
      contact: { emails: [], phones: [] },
      workHistory: [
        {
          role: 'QA Engineer',
          dates: { text: 'Jan 2018 – Feb 2022', citations: cite('Jan 2018 – Feb 2022') },
          citations: cite('QA Engineer'),
        },
      ],
      skills: [
        { skill: 'Playwright', citations: cite('Playwright') },
        { skill: 'Selenium', citations: cite('Selenium') }, // not in the CV: dropped by the check
      ],
      statements: [],
    });
    const seen: (ParseCvCounts | null)[] = [];
    const ai = createAiClient({
      provider: parseCvCountingProvider(fakeProvider({ completion }), (counts) => seen.push(counts)),
      budget: memoryTokenBudget(),
    });
    const checked = await ai.generateStructured({
      ...parseCvRequest([{ id: 'cv', kind: 'cv', text: cv }]),
      workspaceId: '0190d4a2-0000-7000-8000-0000000e7a1e',
      identifiers: { names: ['Maria Santos'], emails: [], phones: [] },
    });
    expect(checked.skills).toHaveLength(1);
    expect(seen).toEqual([{ skills: 2, roles: 1, dated: 1, statements: 0 }]);
  });
});
