import { describe, expect, it } from 'vitest';
import { pageContextSchema, askInputSchema } from './context.ts';
import { fromKeys, toKeys } from './keys.ts';

// Synthetic cast only (docs/00-product/personas.md).
const people = [
  { key: 'C1', candidateId: 'p-sara', name: 'Sara Al Qahtani' },
  { key: 'C2', candidateId: 'p-arjun', name: 'Arjun Menon' },
  { key: 'C3', candidateId: 'p-rana-m', name: 'Rana Malik' },
  { key: 'C4', candidateId: 'p-rana-k', name: 'Rana Khoury' },
];

describe('names never reach the model (ADR-006 point 7)', () => {
  it('replaces full names, then name parts only one person has', () => {
    expect(toKeys('Why is Sara Al Qahtani ranked above Arjun?', people)).toBe('Why is C1 ranked above C2?');
    expect(toKeys('Is Khoury ahead of Malik?', people)).toBe('Is C4 ahead of C3?');
    expect(toKeys('Compare qahtani and MENON', people)).toBe('Compare C1 and C2');
  });

  it('leaves a part two people share for the redaction to replace', () => {
    expect(toKeys('Is Rana strong? Rana Malik is.', people)).toBe('Is Rana strong? C3 is.');
  });

  it('never replaces a part inside another word, nor a particle alone', () => {
    expect(toKeys('Saralee and Al Ain', people)).toBe('Saralee and Al Ain');
  });

  it('turns keys back into names for the recruiter only', () => {
    expect(fromKeys('C1 wrote most of it; C2 and C9 did not.', people)).toBe(
      'Sara Al Qahtani wrote most of it; Arjun Menon and C9 did not.',
    );
  });
});

describe('page context (AIV-P2-028)', () => {
  it('takes a known page and opaque ids only', () => {
    expect(pageContextSchema.safeParse({ page: 'candidates', jobId: crypto.randomUUID() }).success).toBe(true);
    expect(pageContextSchema.safeParse({ page: 'candidates', jobId: 'senior-ai-engineer' }).success).toBe(false);
    expect(pageContextSchema.safeParse({ page: 'billing' }).success).toBe(false);
    expect(pageContextSchema.safeParse({ page: 'desk', workspaceId: crypto.randomUUID() }).success).toBe(false);
  });

  it('refuses an empty or over-long question', () => {
    const context = { page: 'desk' };
    expect(askInputSchema.safeParse({ context, question: '   ' }).success).toBe(false);
    expect(askInputSchema.safeParse({ context, question: 'x'.repeat(501) }).success).toBe(false);
    expect(askInputSchema.parse({ context, question: '  Why?  ' }).question).toBe('Why?');
  });
});
