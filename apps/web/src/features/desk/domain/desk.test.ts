import { getTranslations } from '@credalent/i18n';
import type { DeskJob } from '@credalent/jobs';
import { describe, expect, it } from 'vitest';
import {
  approvalItems,
  byAge,
  closedThisMonth,
  evidenceItems,
  paceRows,
  toApproveItems,
  undeliveredItems,
} from './desk.ts';

const TZ = 'Asia/Dubai';
const now = new Date('2026-11-18T08:00:00Z'); // 18 November, 12:00 in Dubai
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

const row = (title: string, status: 'awaiting_approval' | 'approved', owner: string | null, sentAt = daysAgo(1)) => ({
  jobId: title,
  title,
  hiringOwnerUserId: owner,
  versionId: `${title}-v`,
  version: 2,
  status,
  approvedAt: null,
  sentAt,
});

describe('My desk rubric approvals (AIV-P1-014, AIV-P2-017)', () => {
  it('waiting items come first, oldest first, with the owner named by title; an approved one is done', () => {
    const items = approvalItems(
      [
        row('Senior AI Engineer', 'approved', 'head'),
        row('Staff Backend Engineer', 'awaiting_approval', 'vp', daysAgo(1)),
        row('QA Automation Engineer', 'awaiting_approval', 'vp', daysAgo(3)),
      ],
      new Map([
        ['head', { name: 'Head of Engineering', titled: true }],
        ['vp', { name: 'VP Engineering', titled: true }],
      ]),
      now,
      TZ,
    );
    expect(items.map((i) => [i.job, i.kind === 'approval' && i.done, i.age])).toEqual([
      ['QA Automation Engineer', false, 3],
      ['Staff Backend Engineer', false, 1],
      ['Senior AI Engineer', true, 1],
    ]);
    expect(items[1]).toMatchObject({ owner: { name: 'VP Engineering', titled: true } });
  });

  it('a job with no hiring owner, or one whose name cannot be read, names no one', () => {
    expect(approvalItems([row('QA', 'awaiting_approval', null)], new Map(), now, TZ)[0]).toMatchObject({ owner: null });
    expect(
      approvalItems([row('QA', 'awaiting_approval', 'x')], new Map([['x', { name: '', titled: false }]]), now, TZ)[0],
    ).toMatchObject({
      owner: null,
    });
  });
});

describe('toApproveItems (AIV-P1-084)', () => {
  it('marks a returned version and keeps when the version was made', () => {
    const since = daysAgo(3);
    expect(
      toApproveItems([
        { jobId: 'a', title: 'Senior Backend Engineer', version: 1, status: 'draft', since },
        { jobId: 'b', title: 'Platform Engineer', version: 2, status: 'returned', since },
      ]),
    ).toEqual([
      {
        kind: 'rubric',
        key: 'rubric-a-1',
        jobId: 'a',
        job: 'Senior Backend Engineer',
        version: 1,
        returned: false,
        since,
      },
      { kind: 'rubric', key: 'rubric-b-2', jobId: 'b', job: 'Platform Engineer', version: 2, returned: true, since },
    ]);
  });
});

describe('Waiting on you is ordered oldest first (AIV-P2-017)', () => {
  it('rubric 3 days, pack 1 day, scorecard and triage today', () => {
    const items = byAge(
      [
        { key: 'triage', job: '', since: daysAgo(0) },
        { key: 'scorecard', job: 'Senior AI Engineer', since: new Date('2026-11-18T10:00:00Z') },
        { key: 'pack', job: 'Senior AI Engineer', since: daysAgo(1) },
        { key: 'rubric', job: 'Senior Product Designer', since: daysAgo(3) },
      ],
      now,
      TZ,
    );
    expect(items.map((i) => [i.key, i.age])).toEqual([
      ['rubric', 3],
      ['pack', 1],
      ['triage', 0],
      ['scorecard', 0],
    ]);
  });
});

describe('evidenceItems (AIV-P2-017)', () => {
  const job = { id: 'j', title: 'Senior AI Engineer' };
  it('one waiting request is its candidate, with the reminders sent', () => {
    expect(
      evidenceItems(
        job,
        [{ candidateId: 'omar', status: 'quiet', sentAt: daysAgo(8), followUpsSent: 2 }],
        new Map([['omar', 'Omar Al Suwaidi']]),
      ),
    ).toEqual([
      {
        kind: 'evidence',
        key: 'evidence-j-omar',
        candidateId: 'omar',
        jobId: 'j',
        job: 'Senior AI Engineer',
        candidate: 'Omar Al Suwaidi',
        reminders: 2,
        since: daysAgo(8),
      },
    ]);
  });

  it('several are one row with how many opened it, waiting since the first was sent; drafts and answers are not waiting', () => {
    const requests = [
      { candidateId: 'a', status: 'opened', sentAt: daysAgo(2), followUpsSent: 0 },
      { candidateId: 'b', status: 'sent', sentAt: daysAgo(1), followUpsSent: 0 },
      { candidateId: 'c', status: 'quiet', sentAt: daysAgo(2), followUpsSent: 2 },
      { candidateId: 'd', status: 'sent', sentAt: daysAgo(2), followUpsSent: 0 },
      { candidateId: 'e', status: 'sent', sentAt: daysAgo(2), followUpsSent: 0 },
      { candidateId: 'f', status: 'draft', sentAt: null, followUpsSent: 0 },
      { candidateId: 'g', status: 'answered', sentAt: daysAgo(4), followUpsSent: 0 },
    ];
    expect(evidenceItems(job, requests, new Map())).toEqual([
      {
        kind: 'evidenceGroup',
        key: 'evidence-j',
        jobId: 'j',
        job: 'Senior AI Engineer',
        count: 5,
        opened: 2,
        since: daysAgo(2),
      },
    ]);
    expect(evidenceItems(job, requests.slice(5), new Map())).toEqual([]);
  });
});

const job = (over: Partial<DeskJob>): DeskJob =>
  ({
    id: 'j',
    title: 'Staff Backend Engineer',
    stage: 'collecting_evidence',
    createdAt: daysAgo(14),
    stageChangedAt: daysAgo(8),
    closedAt: null,
    nextDeadline: { on: '2026-11-20', kind: 'shortlist' },
    rubric: { approved: true, latest: 'approved' },
    ...over,
  }) as DeskJob;

describe('paceRows (AIV-P2-018)', () => {
  it('shows days open, days in stage, the deadline and the pace with its reason; closed jobs are not listed', () => {
    const rows = paceRows([job({}), job({ id: 'c', stage: 'closed' })], new Map([['j', 6]]), now, TZ);
    expect(rows).toEqual([
      {
        jobId: 'j',
        job: 'Staff Backend Engineer',
        daysOpen: 14,
        stage: 'collecting_evidence',
        daysInStage: 8,
        deadline: { on: '2026-11-20', kind: 'shortlist' },
        dueIn: 2,
        pace: { pace: 'at_risk', reason: 'requests_open', count: 6 },
      },
    ]);
  });

  it('a job with no deadline is not judged', () => {
    expect(paceRows([job({ nextDeadline: null })], new Map(), now, TZ)[0]).toMatchObject({
      deadline: null,
      dueIn: null,
      pace: { pace: 'no_deadline' },
    });
  });
});

describe('closedThisMonth (AIV-P2-016)', () => {
  it('counts jobs closed in this month in the workspace time zone', () => {
    const jobs = [
      { closedAt: new Date('2026-11-01T00:30:00+04:00') },
      { closedAt: new Date('2026-10-31T21:00:00Z') }, // 1 November, 01:00 in Dubai
      { closedAt: new Date('2026-10-31T19:00:00Z') }, // 31 October, 23:00 in Dubai
      { closedAt: null },
    ];
    expect(closedThisMonth(jobs, '2026-11-18', TZ)).toBe(2);
  });
});

describe('the summary line (AIV-P2-016)', () => {
  it('dates the day in the workspace time zone and counts jobs and waiting items, singular, plural and zero', async () => {
    const t = await getTranslations('en', TZ);
    expect(t('desk.summary', { today: now, jobs: 5, you: 4, others: 4 })).toBe(
      'Wednesday 18 November. 5 jobs in play, 4 things waiting on you, 4 waiting on others.',
    );
    expect(t('desk.summary', { today: now, jobs: 1, you: 1, others: 1 })).toBe(
      'Wednesday 18 November. 1 job in play, 1 thing waiting on you, 1 waiting on others.',
    );
    expect(t('desk.summary', { today: new Date('2026-11-17T20:30:00Z'), jobs: 0, you: 0, others: 0 })).toBe(
      'Wednesday 18 November. 0 jobs in play, nothing waiting on you, nothing waiting on others.',
    );
  });
});

describe('Scenario: My desk lists the request to send again, oldest first (AIV-P1-170)', () => {
  it("Sara's request, not delivered yesterday, comes before Arjun's of today; one with no job title is left out", () => {
    const rows = [
      { requestId: 'r-arjun', jobId: 'j1', failure: 'failed' as const, failedAt: daysAgo(0), message: 'Hi Arjun,' },
      { requestId: 'r-sara', jobId: 'j1', failure: 'bounced' as const, failedAt: daysAgo(1), message: 'Hi Sara,' },
      { requestId: 'r-gone', jobId: 'j-gone', failure: 'failed' as const, failedAt: daysAgo(2), message: 'Hi,' },
    ];
    const items = byAge(
      undeliveredItems(
        rows,
        new Map([['j1', 'Senior AI Engineer']]),
        new Map([
          ['r-sara', 'Sara Al Qahtani'],
          ['r-arjun', 'Arjun Menon'],
        ]),
      ),
      now,
      TZ,
    );
    expect(items.map((i) => [i.kind === 'undelivered' && i.candidate, i.age])).toEqual([
      ['Sara Al Qahtani', 1],
      ['Arjun Menon', 0],
    ]);
    expect(items[0]).toMatchObject({
      requestId: 'r-sara',
      job: 'Senior AI Engineer',
      failure: 'bounced',
      message: 'Hi Sara,',
    });
  });
});
