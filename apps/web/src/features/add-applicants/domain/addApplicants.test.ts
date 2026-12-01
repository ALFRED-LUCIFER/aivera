import { intlConfig } from '@credalent/i18n';
import { SOURCES } from '@credalent/intake';
import { describe, expect, it } from 'vitest';
import { addApplicantsSchema, SOURCE_OPTIONS, summariseCheck, type CvRow } from './addApplicants.ts';

const JOB = '0190d4a2-0000-7000-9000-000000001031';
const F1 = '0190d4a2-0000-7000-8000-0000000000f1';
const F2 = '0190d4a2-0000-7000-8000-0000000000f2';
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `0190d4a2-0000-7000-8000-${String(i).padStart(12, '0')}`);

describe('SOURCE_OPTIONS', () => {
  it("offers every intake source but a member's link (recruiter, AIV-P1-076) exactly once, each with its label", async () => {
    expect(SOURCE_OPTIONS.toSorted()).toEqual(
      SOURCES.filter((s) => s !== 'recruiter' && s !== 'spreadsheet').toSorted(),
    );
    const labels = (await intlConfig('en', 'UTC')).messages.addApplicants.sources;
    expect(SOURCE_OPTIONS.map((s) => labels[s])).toEqual(['LinkedIn', 'Referral', 'Email', 'WhatsApp', 'Careers page']);
  });
});

describe('addApplicantsSchema', () => {
  it("refuses the recruiter source, which is a member's link, not an upload", () => {
    expect(
      addApplicantsSchema.safeParse({ jobId: JOB, rightToProcessConfirmed: true, source: 'recruiter', fileIds: [F1] })
        .success,
    ).toBe(false);
  });

  // AIV-P1-104. SAFETY: mutation check: changed rightToProcessConfirmed from z.literal(true) to z.boolean() -> this test failed (a false tick parsed)
  it.each([false, undefined, 'true'])('refuses the confirmation %s', (value) => {
    const input = { jobId: JOB, source: 'linkedin', fileIds: [F1], rightToProcessConfirmed: value };
    expect(addApplicantsSchema.safeParse(input).success).toBe(false);
  });

  it('takes a job, a source and one or more file ids', () => {
    const input = { jobId: JOB, rightToProcessConfirmed: true, source: 'linkedin', fileIds: [F1, F2], batchId: F2 };
    expect(addApplicantsSchema.parse(input)).toEqual(input);
  });

  // AIV-P1-111. SAFETY: mutation check: removed .max(MAX_BATCH_ARRIVALS) from addApplicantsSchema -> this test failed (201 ids parsed)
  it('takes up to 200 CVs at a time (AIV-P1-101), and refuses 201', () => {
    expect(
      addApplicantsSchema.safeParse({
        jobId: JOB,
        rightToProcessConfirmed: true,
        source: 'email',
        fileIds: ids(200),
        batchId: F1,
      }).success,
    ).toBe(true);
    expect(
      addApplicantsSchema.safeParse({ jobId: JOB, rightToProcessConfirmed: true, source: 'email', fileIds: ids(201) })
        .success,
    ).toBe(false);
  });

  it.each([
    ['no save key (AIV-P1-102)', { jobId: JOB, rightToProcessConfirmed: true, source: 'linkedin', fileIds: [F1] }],
    ['no CV', { jobId: JOB, rightToProcessConfirmed: true, source: 'linkedin', fileIds: [] }],
    ['the same file twice', { jobId: JOB, rightToProcessConfirmed: true, source: 'linkedin', fileIds: [F1, F1] }],
    ['an unknown source', { jobId: JOB, rightToProcessConfirmed: true, source: 'fax', fileIds: [F1] }],
    ['a job that is not an id', { jobId: 'senior-ai-engineer', source: 'email', fileIds: [F1] }],
    ['a file that is not an id', { jobId: JOB, rightToProcessConfirmed: true, source: 'email', fileIds: ['cv.pdf'] }],
    [
      'a workspace from the client',
      { jobId: JOB, rightToProcessConfirmed: true, source: 'email', fileIds: [F1], workspaceId: JOB },
    ],
  ])('refuses %s', (_, input) => {
    expect(addApplicantsSchema.safeParse(input).success).toBe(false);
  });
});

// AIV-P1-102: the check's heading and summary line from the rows not yet added.
const row = (key: string, person: string, extra: Partial<CvRow> = {}): CvRow => ({
  key,
  name: `cv-sample-${key}.pdf`,
  upload: { phase: 'done', fileId: F1 },
  check: {
    fileId: F1,
    key: person,
    known: false,
    name: null,
    onJob: false,
    alsoIn: [],
    submitted: person === 'anna' ? { client: 'Falcon Pay', at: new Date('2026-11-03T10:00:00.000Z') } : null,
  },
  ...extra,
});
describe('summariseCheck', () => {
  it('counts files, people, the CVs merged into a person above and the people the client has seen', () => {
    const rows = [
      row('1', 'sneha'),
      row('2', 'anna'),
      row('3', 'sneha'),
      row('4', 'anna'),
      row('5', 'new-1'),
      row('6', 'gone', { added: 'created' }),
      { key: '7', name: 'cv-sample-7.pdf', upload: { phase: 'checking' } } satisfies CvRow,
    ];
    expect(summariseCheck(rows)).toEqual({
      files: 5,
      people: 3,
      merged: 2,
      submitted: 1,
      repeats: new Set(['3', '4']),
    });
  });
});
