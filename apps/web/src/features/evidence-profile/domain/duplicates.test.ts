import { DUPLICATE_RESOLUTIONS, type DuplicateFlag, type SourceDescription } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { duplicateNotes, resolveDuplicateSchema, RESOLUTIONS } from './duplicates.ts';

// AIV-P1-133: the note's view model. Synthetic cast only: Maria Santos's and Omar Al Suwaidi's write-ups.
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const [MARIA, OMAR] = ['p-maria', 'p-omar'];
const flag = {
  id: 'flag-1',
  sourceId: 's-omar',
  candidateId: OMAR,
  otherSourceId: 's-maria',
  otherCandidateId: MARIA,
  resolution: null,
} as DuplicateFlag;
const described: SourceDescription[] = [
  {
    id: 's-maria',
    candidateId: MARIA,
    kind: 'portal_submission',
    label: 'Retrieval evaluation harness',
    capturedAt: new Date('2026-11-14T08:00:00.000Z'),
  },
  {
    id: 's-omar',
    candidateId: OMAR,
    kind: 'portal_submission',
    label: 'Evaluating retrieval',
    capturedAt: new Date('2026-11-16T08:00:00.000Z'),
  },
];
const names = new Map([
  [MARIA, 'Maria Santos'],
  [OMAR, 'Omar Al Suwaidi'],
]);

describe('duplicateNotes', () => {
  it("each side's own source cites the other side's, linked when the other applied to this job", () => {
    const applied = new Set([MARIA, OMAR]);
    expect(duplicateNotes(OMAR, JOB, [flag], described, names, applied).get('s-omar')).toEqual([
      {
        flagId: 'flag-1',
        kind: 'portal_submission',
        label: 'Retrieval evaluation harness',
        name: 'Maria Santos',
        capturedAt: new Date('2026-11-14T08:00:00.000Z'),
        href: `/app/candidates/${MARIA}?job=${JOB}`,
        resolution: null,
      },
    ]);
    expect(duplicateNotes(MARIA, JOB, [flag], described, names, applied).get('s-maria')).toMatchObject([
      { label: 'Evaluating retrieval', name: 'Omar Al Suwaidi', href: `/app/candidates/${OMAR}?job=${JOB}` },
    ]);
  });

  it('the other applicant on another job only is cited as text', () => {
    expect(duplicateNotes(OMAR, JOB, [flag], described, names, new Set([OMAR])).get('s-omar')).toMatchObject([
      { name: 'Maria Santos', href: null },
    ]);
  });

  it('a flag whose other source is not described cites nothing', () => {
    expect(duplicateNotes(OMAR, JOB, [flag], [], names, new Set()).size).toBe(0);
  });
});

describe('resolveDuplicateSchema', () => {
  it("offers exactly the evidence module's reasons", () => {
    expect(RESOLUTIONS).toEqual(DUPLICATE_RESOLUTIONS);
  });

  it('takes an opaque flag id and one of the three reasons, nothing else', () => {
    const flagId = '0190d4a2-0000-7000-8000-0000000f1a90';
    expect(resolveDuplicateSchema.safeParse({ flagId, resolution: 'same_template' }).success).toBe(true);
    expect(resolveDuplicateSchema.safeParse({ flagId, resolution: 'copied' }).success).toBe(false);
    expect(resolveDuplicateSchema.safeParse({ flagId: 'flag-1', resolution: 'same_template' }).success).toBe(false);
    expect(
      resolveDuplicateSchema.safeParse({ flagId, resolution: 'same_template', name: 'Maria Santos' }).success,
    ).toBe(false);
  });
});
