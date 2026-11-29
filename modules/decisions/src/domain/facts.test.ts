import { describe, expect, it } from 'vitest';
import { changedFields, memberFactsSchema, NO_FACTS, packNoteSchema } from './facts.ts';

// AIV-P1-174: every limit on the recruiter's note and a member's facts, each refused with the i18n key naming the field.
const SARA = {
  notice: 30,
  salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'AED' },
  location: ' Dubai ',
  languages: ['English', 'Arabic'],
  availability: 'Weekdays after 4 pm',
};
const refusal = (input: unknown) => {
  const result = memberFactsSchema.safeParse(input);
  return result.success ? null : result.error.issues.map((i) => i.message);
};

describe('memberFactsSchema', () => {
  it('takes Sara’s facts, trimmed, and every field not given', () => {
    expect(memberFactsSchema.parse(SARA)).toEqual({ ...SARA, location: 'Dubai' });
    expect(memberFactsSchema.parse({ ...NO_FACTS, location: '  ', availability: '' })).toEqual(NO_FACTS);
  });

  it('a notice period of 0 days ("Available now") and 180 days are valid; 200, -1 and 1.5 are not', () => {
    expect(refusal({ ...SARA, notice: 0 })).toBeNull();
    expect(refusal({ ...SARA, notice: 180 })).toBeNull();
    for (const notice of [200, -1, 1.5])
      expect(refusal({ ...SARA, notice })).toEqual(['decisionPack.facts.notice.range']);
  });

  it.each([
    [{ minMinor: 4_500_000, maxMinor: 3_500_000, currency: 'AED' }, 'decisionPack.facts.salary.range'],
    [{ minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'EUR' }, 'decisionPack.facts.salary.currency'],
    [{ minMinor: 3_500_000.5, maxMinor: 4_500_000, currency: 'AED' }, 'decisionPack.facts.salary.range'],
    [{ minMinor: 0, maxMinor: 4_500_000, currency: 'SAR' }, 'decisionPack.facts.salary.range'],
    [{ minMinor: 3_500_000, maxMinor: 2_147_483_648, currency: 'AED' }, 'decisionPack.facts.salary.range'],
  ])('refuses the salary %o with %s', (salary, message) => {
    expect(refusal({ ...SARA, salary })).toEqual([message]);
  });

  it('refuses seven languages, a language over 40 characters, a location over 80 and availability over 120', () => {
    expect(refusal({ ...SARA, languages: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })).toEqual([
      'decisionPack.facts.languages.max',
    ]);
    expect(refusal({ ...SARA, languages: ['x'.repeat(41)] })).toEqual(['decisionPack.facts.languages.length']);
    expect(refusal({ ...SARA, languages: ['Eng\nlish'] })).toEqual(['decisionPack.facts.languages.length']);
    expect(refusal({ ...SARA, location: 'x'.repeat(81) })).toEqual(['decisionPack.facts.location.max']);
    expect(refusal({ ...SARA, availability: 'x'.repeat(121) })).toEqual(['decisionPack.facts.availability.max']);
  });

  it('never repeats the refused value in its error', () => {
    const result = memberFactsSchema.safeParse({ ...SARA, location: `Dubai${'x'.repeat(80)}` });
    expect(JSON.stringify(result.error?.issues)).not.toContain('Dubai');
  });
});

describe('packNoteSchema', () => {
  it('takes 1 to 1,000 characters once trimmed; empty or null clears the note; 1,001 is refused', () => {
    expect(packNoteSchema.parse(' Huda needs a Sunday slot. ')).toBe('Huda needs a Sunday slot.');
    expect(packNoteSchema.parse('   ')).toBeNull();
    expect(packNoteSchema.parse(null)).toBeNull();
    expect(packNoteSchema.safeParse('x'.repeat(1000)).success).toBe(true);
    expect(packNoteSchema.safeParse('x'.repeat(1001)).error?.issues.map((i) => i.message)).toEqual([
      'decisionPack.note.max',
    ]);
  });
});

describe('changedFields', () => {
  it('names the fields whose value differs, in form order', () => {
    const sara = memberFactsSchema.parse(SARA);
    expect(changedFields(NO_FACTS, sara)).toEqual(['notice', 'salary', 'location', 'languages', 'availability']);
    expect(changedFields(sara, { ...sara, salary: null })).toEqual(['salary']);
    expect(changedFields(sara, sara)).toEqual([]);
  });
});
