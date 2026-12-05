import type { JobFirstPasses, NextStep } from '@credalent/assessment';
import { worthYourTime } from '@credalent/assessment';
import type { NewApplication, Source } from '@credalent/intake';
import { describe, expect, it } from 'vitest';
import { PAGE_SIZE, parseView, rowsInView, toInbox, type InboxJob } from './inbox.ts';

// AIV-P1-021: the Inbox fold. The Inbox artboard's applicants, synthetic cast only (docs/00-product/personas.md).
const NOW = new Date('2026-11-17T08:00:00.000Z');
const day = (d: number, h = 8) => new Date(Date.UTC(2026, 10, d, h));

const application = (
  personId: string,
  displayName: string,
  arrivals: [Source, Date, cvHash?: string][],
  submittedToClientAt: Date | null = null,
): NewApplication => ({
  applicationId: `a-${personId}-${arrivals[0]?.[1].toISOString()}`,
  personId,
  displayName,
  submittedToClientAt,
  arrivals: arrivals.map(([source, receivedAt, cvHash]) => ({ source, receivedAt, cvHash: cvHash ?? null })),
});
const pass = (candidateId: string, backed: number, nextStep: NextStep) => ({
  candidateId,
  resultId: `r-${candidateId}`,
  backed,
  mustHaves: [0, 1, 2].map((i) => ({
    competencyId: `c${i}`,
    status: i < backed ? ('backed' as const) : ('claim' as const),
    itemIds: [],
  })),
  nextStep,
  restsOn: null,
});
const ready = (...firstPasses: ReturnType<typeof pass>[]): JobFirstPasses => ({ status: 'ready', firstPasses });

const QA: InboxJob = {
  id: 'j-qa',
  title: 'QA Automation Engineer',
  applications: [
    application('p-fatima', 'Fatima Al Hammadi', [
      ['linkedin', day(14)],
      ['referral', day(15)],
    ]),
    application('p-mark', 'Mark Reyes', [['whatsapp', day(16)]]),
  ],
  firstPasses: ready(pass('p-fatima', 3, 'assess_fully'), pass('p-mark', 2, 'request_work_sample')),
};
const AI: InboxJob = {
  id: 'j-ai',
  title: 'Senior AI Engineer',
  applications: [
    application('p-paolo', 'Paolo Garcia', [['email', day(15)]]),
    application('p-anna', 'Anna Schmidt', [['referral', day(15)]], day(3)),
    application('p-youssef', 'Youssef Aziz', [['linkedin', day(16)]]),
    // Not reached by the worker yet: no first pass.
    application('p-sneha', 'Sneha Iyer', [['careers_page', day(16, 9)]]),
  ],
  firstPasses: ready(
    pass('p-paolo', 0, 'request_evidence'),
    pass('p-anna', 2, 'check_before_acting'),
    pass('p-youssef', 1, 'request_evidence'),
  ),
  // AIV-P1-267: Sneha's CV could not be read automatically: a person reads it.
  needsLook: new Set(['p-sneha']),
};
const BACKEND: InboxJob = {
  id: 'j-be',
  title: 'Staff Backend Engineer',
  applications: [application('p-youssef', 'Youssef Aziz', [['linkedin', day(16, 10)]])],
  firstPasses: { status: 'awaiting_rubric' },
};

const inbox = toInbox([QA, AI, BACKEND], worthYourTime, NOW);
const names = (view: Parameters<typeof rowsInView>[1]) => rowsInView(inbox, view).map((row) => row.name);

describe('Scenario: Header and views', () => {
  it('counts arrivals, sources and people, merged one row per person', () => {
    expect(inbox.lead).toEqual({
      arrivals: 8,
      since: day(14),
      sinceThisWeek: true,
      sources: 5,
      several: 1,
    });
    expect(inbox.rows).toHaveLength(6);
  });

  it('names an arrival older than a week by its date, not its weekday', () => {
    expect(toInbox([QA], worthYourTime, new Date('2026-11-30T08:00:00.000Z')).lead.sinceThisWeek).toBe(false);
  });

  it('fills each view by its rule', () => {
    expect(names('worth')).toEqual(['Fatima Al Hammadi', 'Mark Reyes', 'Anna Schmidt']);
    expect(names('needsEvidence')).toEqual(['Mark Reyes', 'Youssef Aziz', 'Paolo Garcia']);
    expect(names('needsLook')).toEqual(['Sneha Iyer']);
    expect(names('severalJobs')).toEqual(['Youssef Aziz']);
    expect(names('submitted')).toEqual(['Anna Schmidt']);
  });
});

describe('Scenario: A row shows what the first pass rests on', () => {
  it('keeps every source of a person once, first arrival first', () => {
    const fatima = inbox.rows.find((row) => row.name === 'Fatima Al Hammadi');
    expect(fatima).toMatchObject({ sources: ['linkedin', 'referral'], jobTitle: 'QA Automation Engineer', jobs: 1 });
    expect(fatima?.firstPass).toMatchObject({ status: 'done', backed: 3, of: 3, nextStep: 'assess_fully' });
  });

  it('shows a person in two jobs once, under their stronger first pass, counting both jobs', () => {
    const youssef = inbox.rows.filter((row) => row.name === 'Youssef Aziz');
    expect(youssef).toEqual([
      expect.objectContaining({ jobTitle: 'Senior AI Engineer', jobs: 2, sources: ['linkedin'] }),
    ]);
  });
});

describe('Scenario: Strongest first, nobody rejected', () => {
  // SAFETY: mutation check: sorted `stronger` by backed ascending -> this test failed
  it('orders everyone by must-haves backed, highest first, and keeps everyone, without a first pass last', () => {
    expect(names('everyone')).toEqual([
      'Fatima Al Hammadi',
      'Mark Reyes',
      'Anna Schmidt',
      'Youssef Aziz',
      'Paolo Garcia',
      'Sneha Iyer',
    ]);
    expect(inbox.rows.at(-1)?.firstPass).toEqual({ status: 'pending' });
  });

  it('breaks a tie by the latest arrival', () => {
    // Mark (16 Nov) and Anna (15 Nov) both have 2 of 3.
    expect(names('everyone').indexOf('Mark Reyes')).toBeLessThan(names('everyone').indexOf('Anna Schmidt'));
  });

  it('pages 25 at a time', () => expect(PAGE_SIZE).toBe(25));
});

describe('Scenario: Empty inbox', () => {
  it('has no rows and no arrivals', () => {
    expect(toInbox([{ ...QA, applications: [] }], worthYourTime, NOW)).toEqual({
      rows: [],
      worth: [],
      lead: { arrivals: 0, since: null, sinceThisWeek: false, sources: 0, several: 0 },
    });
  });
});

describe('parseView', () => {
  it('accepts a known view and turns anything else into Everyone', () => {
    expect(parseView('needsEvidence')).toBe('needsEvidence');
    expect(parseView('"><script>')).toBe('everyone');
    expect(parseView(null)).toBe('everyone');
  });
});

// AIV-P1-022: flags for several jobs and already submitted.
describe('Scenario: Best fit only among jobs with an approved rubric', () => {
  // SAFETY: mutation check: ranked `awaiting_rubric` like `pending` (-1) in `rank` -> this test failed (draft job shown)
  it('shows a person under a job with an approved guide, even when a draft-guide job has the later arrival', () => {
    const draft: InboxJob = {
      id: 'j-design',
      title: 'Senior Product Designer',
      applications: [application('p-sneha', 'Sneha Iyer', [['linkedin', day(17)]])],
      firstPasses: { status: 'awaiting_rubric' },
    };
    const sneha = toInbox([AI, draft], worthYourTime, NOW).rows.find((row) => row.name === 'Sneha Iyer');
    expect(sneha).toMatchObject({ jobTitle: 'Senior AI Engineer', jobs: 2, firstPass: { status: 'pending' } });
  });
});

describe('Scenario: Already submitted', () => {
  // SAFETY: mutation check: removed the `check_before_acting` override -> this test failed (Assess fully)
  it('flags the latest submission and makes the next step Check before acting, on any of their jobs', () => {
    const elsewhere: InboxJob = {
      id: 'j-pm',
      title: 'Senior Product Manager, Payments',
      applications: [application('p-fatima', 'Fatima Al Hammadi', [['email', day(16)]], day(5))],
      firstPasses: ready(),
    };
    const late = { ...QA, applications: QA.applications.map((a) => ({ ...a, submittedToClientAt: day(2) })) };
    const fatima = toInbox([late, elsewhere], worthYourTime, NOW).rows.find((r) => r.name === 'Fatima Al Hammadi');
    expect(fatima).toMatchObject({
      jobTitle: 'QA Automation Engineer',
      submittedAt: day(5),
      firstPass: { status: 'done', nextStep: 'check_before_acting' },
    });
    expect(inbox.rows.find((row) => row.name === 'Mark Reyes')?.submittedAt).toBeNull();
  });
});

const cv = (h: string) => h.repeat(64);
// Youssef's applications, one job per list of arrivals.
const jobsWith = (...arrivals: [Source, Date, cvHash?: string][][]): InboxJob[] =>
  arrivals.map((a, i) => ({
    id: `j-${i}`,
    title: `Job ${i}`,
    applications: [application('p-youssef', 'Youssef Aziz', a)],
    firstPasses: ready(pass('p-youssef', 0, 'request_evidence')),
  }));
const sameCv = (jobs: InboxJob[]) => toInbox(jobs, worthYourTime, NOW).rows[0]?.sameCv;

describe('Scenario: Same CV to five roles', () => {
  // SAFETY: mutation check: dropped the one-hash check in `sameCv` -> "is not the same CV for one job, ..." failed
  it('is the same CV when every one of several applications came with one and the same CV', () => {
    const five = [12, 13, 14, 15, 16].map((d) => [['linkedin', day(d), cv('a')]] as [Source, Date, string][]);
    expect(sameCv(jobsWith(...five))).toBe(true);
    // A later arrival without a CV (a link the recruiter added) does not change that.
    expect(
      sameCv(
        jobsWith(
          [
            ['linkedin', day(12), cv('a')],
            ['recruiter', day(13)],
          ],
          [['email', day(14), cv('a')]],
        ),
      ),
    ).toBe(true);
  });

  it('is not the same CV for one job, a different CV on one job, or an application with no CV', () => {
    expect(sameCv(jobsWith([['linkedin', day(12), cv('a')]]))).toBe(false);
    expect(sameCv(jobsWith([['linkedin', day(12), cv('a')]], [['linkedin', day(13), cv('b')]]))).toBe(false);
    expect(sameCv(jobsWith([['linkedin', day(12), cv('a')]], [['spreadsheet', day(13)]]))).toBe(false);
  });
});
