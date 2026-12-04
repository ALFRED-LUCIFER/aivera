import { describe, expect, it } from 'vitest';
import { answersOf, initialItems, isGitHubLogin, portalToken, saveInput } from './portal.ts';

// AIV-P1-041: the portal's fields and the input its actions accept. Synthetic values only.
const C1 = '0190d4a2-0000-7000-8000-0000000c0e01';
const C2 = '0190d4a2-0000-7000-8000-0000000c0e02';
const token = 'synthetic_portal_token_for_tests_only_00000';
const page = {
  jobTitle: 'Senior AI Engineer',
  candidateName: 'Youssef Aziz',
  items: [
    {
      competencyId: C1,
      itemId: 'item-1',
      names: ['Arabic and bilingual NLP'],
      claim: 'I built a Gulf Arabic evaluation set.',
      listedProfile: false,
    },
    {
      competencyId: C2,
      itemId: 'item-2',
      names: ['Cost and reliability'],
      claim: 'I cut cost per request by 40%.',
      listedProfile: false,
    },
  ],
  answers: [{ competencyId: C2, link: 'https://work.credalent.example/cost', fileId: null, interview: false }],
  answered: false,
  confirmLogin: false,
  login: null,
};

describe('the portal fields', () => {
  it('Scenario: Save and finish later: the saved answers fill the fields again, and only filled items are saved', () => {
    const items = initialItems(page);
    const first = { link: '', interview: false, fileId: null, upload: { phase: 'idle' as const }, tooLarge: false };
    expect(items[C2]?.link).toBe('https://work.credalent.example/cost');
    expect(items[C1]).toEqual(first);
    expect(answersOf({ ...items, [C1]: { ...first, link: '  ' } })).toEqual(page.answers);
    expect(answersOf({ ...items, [C1]: { ...first, interview: true } })).toHaveLength(2);
  });

  it('the actions take only a well-formed token, http(s) links and ids', () => {
    expect(portalToken.safeParse(token).success).toBe(true);
    expect(portalToken.safeParse('../etc').success).toBe(false);
    const answer = { competencyId: C1, link: 'javascript:alert(1)', fileId: null, interview: false };
    expect(saveInput.safeParse({ token, answers: [answer], send: true }).success).toBe(false);
    expect(
      saveInput.safeParse({ token, answers: [{ ...answer, link: 'https://x.credalent.example' }], send: true }).success,
    ).toBe(true);
    expect(
      saveInput.safeParse({ token, answers: [{ ...answer, link: null, workspaceId: C2 }], send: true }).success,
    ).toBe(false);
    // AIV-P1-210 Scenario Outline: "ftp://example.com/repo" in the listed-profile slot is refused as invalid.
    expect(
      saveInput.safeParse({ token, answers: [{ ...answer, link: 'ftp://example.com/repo' }], send: true }).success,
    ).toBe(false);
  });
});

describe('isGitHubLogin (AIV-P1-187)', () => {
  it.each(['maria-credalent-example', 'Maria-Credalent-Example', 'a'.repeat(39)])('accepts %j', (login) => {
    expect(isGitHubLogin(login)).toBe(true);
  });
  it.each(['-maria', 'maria-', 'maria--santos', 'https://github.com/maria-credalent-example', 'a'.repeat(40), ''])(
    'refuses %j',
    (login) => {
      expect(isGitHubLogin(login)).toBe(false);
    },
  );
});
