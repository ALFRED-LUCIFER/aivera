import { describe, expect, it } from 'vitest';
import { editDetailsSchema } from './editDetails.ts';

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
