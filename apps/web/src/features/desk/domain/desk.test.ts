import type { JobRanking, RankingRow } from '@credalent/assessment';
import { getTranslations } from '@credalent/i18n';
import { describe, expect, it } from 'vitest';
import {
  approvalItems,
  byAge,
  dayPart,
  jobCard,
  needsYou,
  needsYouFor,
  nextAction,
  proofItem,
  toApproveItems,
  undeliveredItems,
  type JobFacts,
  type YouItem,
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

describe("proofItem: the job's evidence waiting on proof (AIV-P1-266)", () => {
  const job = { id: 'j', title: 'QA Automation Engineer' };
  it('counts the requests still with candidates, since the first was sent; drafts and answers are not waiting', () => {
    const requests = [
      { status: 'opened', sentAt: daysAgo(2) },
      { status: 'sent', sentAt: daysAgo(1) },
      { status: 'quiet', sentAt: daysAgo(3) },
      { status: 'draft', sentAt: null },
      { status: 'answered', sentAt: daysAgo(4) },
    ];
    expect(proofItem(job, requests)).toEqual({
      kind: 'proof',
      key: 'proof-j',
      jobId: 'j',
      job: 'QA Automation Engineer',
      count: 3,
      since: daysAgo(3),
    });
    expect(proofItem(job, requests.slice(3))).toBeNull();
  });
});

describe('Scenario Outline: The next action per job (AIV-P1-266)', () => {
  const none: JobFacts = { shortlistToSend: null, round2: null, toInterview: 0, verifyFirst: 0, acts: true };
  it.each([
    ['a shortlist is ready and not shared', { shortlistToSend: 'pk1', round2: 'pk2', toInterview: 3 }, 'sendShortlist'],
    ['a pack waits on a Round 2 decision', { round2: 'pk2', toInterview: 3, verifyFirst: 2 }, 'decideRound2'],
    ['3 Interview candidates are not yet chosen', { toInterview: 3, verifyFirst: 2 }, 'reviewTop'],
    ['no Interview candidates, 3 Verify first', { verifyFirst: 3 }, 'askProof'],
    ['nobody is assessed yet', {}, 'addCvs'],
    // A hiring owner neither sends, invites, requests nor adds CVs: only Round 2 is theirs to decide.
    ['a hiring owner, a shortlist ready', { acts: false, shortlistToSend: 'pk1', toInterview: 3 }, 'openCandidates'],
    ['a hiring owner, a pack waits on Round 2', { acts: false, round2: 'pk2', verifyFirst: 3 }, 'decideRound2'],
    ['a hiring owner, nobody assessed yet', { acts: false }, 'openCandidates'],
  ] as const)('%s: %s', (_situation, facts, kind) => {
    expect(nextAction({ ...none, ...facts }).kind).toBe(kind);
  });

  it('reads as the card says it', async () => {
    const t = await getTranslations('en', TZ);
    expect(t('desk.simple.askProof', { count: 3 })).toBe('Ask 3 for proof');
    expect(nextAction({ ...none, verifyFirst: 3 })).toEqual({ kind: 'askProof', count: 3 });
    expect(nextAction({ ...none, shortlistToSend: 'pk1' })).toEqual({ kind: 'sendShortlist', packId: 'pk1' });
    expect(nextAction({ ...none, toInterview: 5 })).toEqual({ kind: 'reviewTop', count: 3 });
    expect(nextAction({ ...none, toInterview: 2 })).toEqual({ kind: 'reviewTop', count: 2 });
    expect(t('desk.simple.reviewTop', { count: 2 })).toBe('Review top 2');
    expect(
      ['sendShortlist', 'decideRound2', 'addCvs', 'openCandidates'].map((k) => t(`desk.simple.${k}` as never)),
    ).toEqual(['Send shortlist', 'Decide Round 2', 'Add CVs', 'Open candidates']);
  });
});

describe('The greeting by the hour in the workspace time zone (AIV-P1-266)', () => {
  // Dubai is UTC+4.
  it.each([
    ['2026-12-05T03:59:00Z', 'morning'],
    ['2026-12-05T07:59:00Z', 'morning'],
    ['2026-12-05T08:00:00Z', 'afternoon'],
    ['2026-12-05T13:59:00Z', 'afternoon'],
    ['2026-12-05T14:00:00Z', 'evening'],
    ['2026-12-05T19:59:00Z', 'evening'],
    ['2026-12-05T20:00:00Z', 'morning'],
  ])('%s is %s', (at, part) => {
    expect(dayPart(new Date(at), TZ)).toBe(part);
  });

  it('"Good morning", the day, and how many things need her, singular, plural and zero', async () => {
    const t = await getTranslations('en', TZ);
    const today = new Date('2026-12-05T04:30:00Z'); // Saturday 5 December, 08:30 in Dubai
    expect(t('desk.simple.greeting', { part: dayPart(today, TZ) })).toBe('Good morning');
    expect(t('desk.simple.lead', { today, count: 3 })).toBe(
      'Saturday 5 December. 3 things need you today. Everything else is moving on its own.',
    );
    expect(t('desk.simple.lead', { today, count: 1 })).toBe(
      'Saturday 5 December. 1 thing needs you today. Everything else is moving on its own.',
    );
    expect(t('desk.simple.lead', { today, count: 0 })).toBe('Saturday 5 December. Nothing needs you today.');
  });
});

const item = (kind: YouItem['kind']) => ({ kind, key: kind, job: 'j', since: now, age: 0 }) as YouItem;

describe('"Things need you today" counts every action card, the kept items too (AIV-P1-266)', () => {
  it('the new cards, a rubric to approve, an undelivered request, a client answer and an answered request', () => {
    expect(
      needsYou({
        you: [item('interview'), item('proof'), item('pack'), item('rubric'), item('undelivered')],
        clientsReceived: [{ shareId: 's', job: 'j', client: 'Falcon Pay', href: '/app' }],
        answered: [{ requestId: 'r', candidate: null, job: 'j', href: '/app', refused: 0 }],
      }),
    ).toBe(7);
    expect(needsYou({ you: [], clientsReceived: [], answered: [] })).toBe(0);
  });

  // AIV-P1-283 "Needs your action matches My desk": the Jobs list counts the same cards, per job.
  it("one job's cards: those that name it, never the Inbox's triage card, which names no job", () => {
    const desk = {
      you: [item('interview'), item('proof'), { ...item('scorecard'), job: 'other' }, { ...item('triage'), job: '' }],
      clientsReceived: [{ shareId: 's', job: 'j', client: 'Falcon Pay', href: '/app' }],
      answered: [{ requestId: 'r', candidate: null, job: 'j', href: '/app', refused: 0 }],
    };
    expect(needsYouFor(desk, 'j')).toBe(4);
    expect(needsYouFor(desk, 'other')).toBe(1);
  });
});

/** A ranking row whose verified score is `verified`; the rest is what the desk does not read. */
const rankingRow = (candidateId: string, backedScore: number, verified: number | null) =>
  ({ candidateId, backedScore, verifiedScore: verified, upperBound: backedScore }) as RankingRow;

const app = (personId: string, stage: 'new' | 'interview' = 'new') => ({
  applicationId: `a-${personId}`,
  personId,
  stage,
});
const pack = (id: string, active: number) => ({
  id,
  status: 'ready',
  links: { active, expired: 0, revoked: 0 },
});

describe("A job's card: best match, buckets and the people to invite (AIV-P1-266)", () => {
  const job = { id: 'qa', title: 'QA Automation Engineer', client: 'Falcon Pay' };
  // Priya, Daniel and Hessa: Interview. Ali and Mona: Verify first. Rami was merged away. Noor is chosen already.
  const ranking: JobRanking = {
    status: 'ranked',
    rubricVersionId: 'v1',
    rows: [
      rankingRow('rami', 90, 80),
      rankingRow('priya', 82, 60),
      rankingRow('noor', 80, 60),
      rankingRow('daniel', 78, 50),
      rankingRow('hessa', 74, 40),
      rankingRow('ali', 70, 10),
      rankingRow('mona', 64, 0),
      rankingRow('omar', 52, 0),
      rankingRow('maria', 30, null),
    ],
  };
  const applications = [
    app('priya'),
    app('noor', 'interview'),
    app('daniel'),
    app('hessa'),
    app('ali'),
    app('mona'),
    app('omar'),
    app('maria'),
    app('youssef'),
  ];

  it('the best backed match of current applicants, the bucket counts, and the Interview ones not yet chosen', () => {
    const { card, toInvite } = jobCard(job, applications, ranking, [pack('pk1', 0)], true);
    expect(card).toEqual({
      jobId: 'qa',
      title: 'QA Automation Engineer',
      client: 'Falcon Pay',
      cvs: 9,
      best: 82,
      // Hessa is 74 with 40 verified: 54% of the match, so Interview.
      counts: { interview: 4, verifyFirst: 2, maybe: 1, moreEvidence: 1 },
      next: { kind: 'sendShortlist', packId: 'pk1' },
    });
    expect(toInvite).toEqual(['a-priya', 'a-daniel', 'a-hessa']);
  });

  it('a shared ready pack waits on the Round 2 decision; a decided one asks nothing', () => {
    expect(jobCard(job, applications, ranking, [pack('pk2', 1)], true).card.next).toEqual({
      kind: 'decideRound2',
      packId: 'pk2',
    });
    expect(jobCard(job, applications, ranking, [{ ...pack('pk3', 0), status: 'decided' }], true).card.next).toEqual({
      kind: 'reviewTop',
      count: 3,
    });
  });

  it('nobody assessed yet, or a rubric not approved: no best match, and "Add CVs"', () => {
    const { card, toInvite } = jobCard(job, [], { status: 'awaiting_rubric' }, [], true);
    expect([card.best, card.cvs, card.next, toInvite]).toEqual([null, 0, { kind: 'addCvs' }, []]);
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
