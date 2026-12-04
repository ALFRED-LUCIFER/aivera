import { describe, expect, it } from 'vitest';
import { coversMembers, mayDecide, newMembers } from './pack.ts';

// AIV-P2-009 domain rules. Opaque ids only.
const [SARA, ARJUN, HUDA] = ['c-sara', 'c-arjun', 'c-huda'] as const;

describe('mayDecide: the recruiter records, the hiring owner reviews (AIV-P1-217)', () => {
  it.each([
    ['an admin', 'admin', true],
    ['a recruiter', 'recruiter', true],
    ['a hiring owner, named on the job or not', 'hiring_owner', false],
    ['an interviewer', 'interviewer', false],
  ] as const)('%s: %s', (_label, role, may) => {
    // SAFETY: mutation check: replaced mayDecide's role conditions with `true` -> the hiring owner and interviewer rows failed
    expect(mayDecide({ role })).toBe(may);
  });
});

describe('newMembers: a candidate appears once', () => {
  it('drops a candidate already in the pack and one named twice in the same add', () => {
    const adding = [{ candidateId: SARA }, { candidateId: ARJUN }, { candidateId: ARJUN }];
    expect(newMembers([SARA], adding)).toEqual([{ candidateId: ARJUN }]);
    expect(newMembers([], [{ candidateId: SARA }, { candidateId: SARA }])).toEqual([{ candidateId: SARA }]);
  });
});

describe('coversMembers: one decision for every member', () => {
  it.each([
    ['every member once', [SARA, ARJUN, HUDA], true],
    ['a member missing', [SARA, ARJUN], false],
    ['a member twice', [SARA, ARJUN, ARJUN], false],
    ['someone not in the pack', [SARA, ARJUN, 'c-daniel'], false],
  ])('%s -> %s', (_label, decided, expected) => {
    expect(coversMembers([SARA, ARJUN, HUDA], decided)).toBe(expected);
  });
});
