import { describe, expect, it } from 'vitest';
import { deadlineOf, editDetailsSchema } from './editDetails.ts';

const JOB = '0190d4a2-0000-7000-8000-000000000003';

describe('Edit job details: the add-a-job rules (AIV-P1-207)', () => {
  it('needs a title, trims every field, and keeps an empty location as none', () => {
    expect(
      editDetailsSchema.safeParse({ jobId: JOB, title: ' Senior AI Engineer ', description: ' x ', location: ' ' }),
    ).toMatchObject({ success: true, data: { title: 'Senior AI Engineer', description: 'x', location: null } });
    expect(editDetailsSchema.safeParse({ jobId: JOB, title: '  ', description: '', location: '' }).success).toBe(false);
  });

  it('holds the add-a-job length limits', () => {
    const ok = { jobId: JOB, title: 'x'.repeat(200), description: 'x'.repeat(20_000), location: 'x'.repeat(200) };
    expect(editDetailsSchema.safeParse(ok).success).toBe(true);
    for (const field of ['title', 'location'] as const)
      expect(editDetailsSchema.safeParse({ ...ok, [field]: 'x'.repeat(201) }).success).toBe(false);
    expect(editDetailsSchema.safeParse({ ...ok, description: 'x'.repeat(20_001) }).success).toBe(false);
  });
});

const ok = { jobId: JOB, title: 'QA Automation Engineer', description: '', location: '' };
const parse = (extra: object) => editDetailsSchema.parse({ ...ok, ...extra });

describe('The next deadline (AIV-P2-018)', () => {
  it("takes a real day with what is due, or empty for none; left out keeps the job's", () => {
    expect(deadlineOf(parse({ deadlineOn: '2026-11-25', deadlineKind: 'shortlist' }))).toEqual({
      on: '2026-11-25',
      kind: 'shortlist',
    });
    expect(deadlineOf(parse({ deadlineOn: '2026-11-25', deadlineKind: 'decision' }))).toEqual({
      on: '2026-11-25',
      kind: 'decision',
    });
    expect(deadlineOf(parse({ deadlineOn: '', deadlineKind: 'shortlist' }))).toBeNull();
    expect(deadlineOf(parse({}))).toBeUndefined();
  });

  it('refuses a day that is not one, and an unknown kind', () => {
    expect(editDetailsSchema.safeParse({ ...ok, deadlineOn: '2026-02-30' }).success).toBe(false);
    expect(editDetailsSchema.safeParse({ ...ok, deadlineOn: '25 Nov' }).success).toBe(false);
    expect(editDetailsSchema.safeParse({ ...ok, deadlineOn: '2026-11-25', deadlineKind: 'offer' }).success).toBe(false);
  });
});
