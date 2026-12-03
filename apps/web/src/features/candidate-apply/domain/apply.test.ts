import { describe, expect, it } from 'vitest';
import { applyErrors, applyInput, badLink, countWord, filledLinks } from './apply.ts';

describe('countWord and badLink', () => {
  it('writes the rubric size as the copy reads, and flags only a filled link that is not a web address', () => {
    expect([countWord(6), countWord(4), countWord(11)]).toEqual(['six', 'four', '11']);
    expect([badLink(''), badLink('  '), badLink('https://a.credalent.example'), badLink('nope')]).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });
});

// AIV-P3-008: the form's schema, which the browser and the server both parse. Synthetic cast only.
const valid = {
  slug: 'senior-ai-engineer-3f9a1c0b2d4e',
  applyKey: '0190d4a2-0000-7000-8000-00000000a901',
  fullName: 'Sara Al Qahtani',
  email: 'sara.alqahtani@example.com',
  location: 'Riyadh, Saudi Arabia',
  cvFileId: null,
  workLinks: ['https://github.com/example/llm-eval-harness', ''],
  consent: true,
};

describe('applyInput', () => {
  it('accepts a full application, and one with a CV and no work links', () => {
    expect(applyErrors(valid)).toBeNull();
    expect(applyErrors({ ...valid, cvFileId: '0190d4a2-0000-7000-8000-00000000f001', workLinks: ['', ''] })).toBeNull();
  });

  // SAFETY: mutation check: changed consent: z.literal(true) to z.boolean() -> this test failed (no message, the form would send)
  it('Scenario: Consent is required: "Tick the box to agree before you send."', () => {
    expect(applyErrors({ ...valid, consent: false })).toEqual({ consent: 'consentRequired' });
    expect(applyInput.safeParse({ ...valid, consent: undefined }).success).toBe(false);
  });

  it('asks for a name and a well-formed email, one message per field', () => {
    expect(applyErrors({ ...valid, fullName: '   ', email: 'sara' })).toEqual({
      fullName: 'fullNameRequired',
      email: 'emailInvalid',
    });
  });

  it('takes web links only, and a blank link is no link', () => {
    expect(applyErrors({ ...valid, workLinks: ['javascript:alert(1)', ''] })).toEqual({ workLinks: 'linkInvalid' });
    expect(applyErrors({ ...valid, workLinks: ['not a link', ''] })).toEqual({ workLinks: 'linkInvalid' });
    expect(applyErrors({ ...valid, workLinks: ['', ''] })).toBeNull();
    expect(filledLinks(['https://a.credalent.example', ''])).toEqual(['https://a.credalent.example']);
  });

  it('names the job by its public slug and refuses anything else posted, such as a workspace or job id', () => {
    expect(applyInput.safeParse({ ...valid, slug: 'Not A Slug' }).success).toBe(false);
    expect(applyInput.safeParse({ ...valid, workspaceId: '0190d4a2-0000-7000-8000-000000000001' }).success).toBe(false);
    expect(applyInput.safeParse({ ...valid, jobId: '0190d4a2-0000-7000-8000-000000001031' }).success).toBe(false);
  });

  it('allows at most two work links', () => {
    expect(applyInput.safeParse({ ...valid, workLinks: ['', '', ''] }).success).toBe(false);
  });
});
