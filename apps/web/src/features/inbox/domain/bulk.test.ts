import { describe, expect, it } from 'vitest';
import { applicationsToMove, outcomeOf } from './bulk.ts';
import type { InboxRow } from './inbox.ts';

// AIV-P1-023: what a bulk move acts on and what it reports. Synthetic cast only (personas.md).
const row = (personId: string, name: string, applicationIds: string[]): InboxRow => ({
  personId,
  name,
  sources: ['careers_page'],
  jobId: 'j-be',
  jobTitle: 'Staff Backend Engineer',
  jobs: applicationIds.length,
  sameCv: false,
  applicationId: applicationIds[0] ?? '',
  applicationIds,
  firstPass: { status: 'pending' },
  submittedAt: null,
  latest: new Date('2026-11-16T08:00:00.000Z'),
  needsLook: false,
});
const rows = [
  row('p-fatima', 'Fatima Al Hammadi', ['a-fatima']),
  row('p-tarek', 'Tarek Mansour', ['a-tarek-be', 'a-tarek-ai']),
  row('p-paolo', 'Paolo Garcia', ['a-paolo']),
];

describe('applicationsToMove', () => {
  it('Assess fully takes only the best-fit application; the talent pool every new one (owner, #87)', () => {
    expect(applicationsToMove(rows, ['p-fatima', 'p-tarek'], 'assessing')).toEqual(['a-fatima', 'a-tarek-be']);
    expect(applicationsToMove(rows, ['p-tarek'], 'in_pool')).toEqual(['a-tarek-be', 'a-tarek-ai']);
    expect(applicationsToMove(rows, [], 'in_pool')).toEqual([]);
  });
});

describe('Scenario: Partial failure is reported', () => {
  it('"1 of 2 done", naming who withdrew', () => {
    expect(
      outcomeOf(rows, ['p-fatima', 'p-paolo'], 'assessing', [{ applicationId: 'a-paolo', reason: 'withdrawn' }]),
    ).toEqual({
      to: 'assessing',
      done: 1,
      total: 2,
      skipped: [{ name: 'Paolo Garcia', reason: 'withdrawn' }],
    });
  });

  it('counts a person done only when none of their applications was skipped', () => {
    expect(outcomeOf(rows, ['p-tarek'], 'in_pool', [{ applicationId: 'a-tarek-ai', reason: 'moved' }])).toMatchObject({
      done: 0,
      total: 1,
    });
    expect(outcomeOf(rows, ['p-tarek', 'p-fatima'], 'assessing', [])).toEqual({
      to: 'assessing',
      done: 2,
      total: 2,
      skipped: [],
    });
  });
});
