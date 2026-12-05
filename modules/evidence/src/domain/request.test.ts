import { describe, expect, it } from 'vitest';
import {
  answeredAll,
  answersFor,
  canMove,
  claimGroups,
  DEFAULT_FOLLOW_UP,
  followUpDueAt,
  followUpPolicy,
  followUpStep,
  notesOf,
  openClaims,
  portalOpen,
  REQUEST_STATUSES,
  splitProfileAnswer,
  spreadAnswers,
  submissionsOf,
  type PortalAnswer,
} from './request.ts';

const JOB = 'job-sae';
const item = (
  id: string,
  provenance: 'claim' | 'awaiting-defence' | 'corroborated' | 'submitted',
  competencyId: string,
  jobId = JOB,
  limit = 'CV statement only; nothing to inspect yet.',
) => ({
  id,
  excerpt: `excerpt ${id}`,
  provenance,
  limit,
  competencies: [{ jobId, competencyId }],
});

describe('Scenario: Only a person can send', () => {
  // SAFETY: mutation check: TRANSITIONS.draft.sent set to 'system' -> this test failed
  it('the system can never move a draft, or anything else, to sent', () => {
    for (const from of REQUEST_STATUSES) expect(canMove(from, 'sent', 'system'), from).toBe(false);
    expect(canMove('draft', 'sent', 'user')).toBe(true);
  });

  it.each([
    ['sent', 'opened', 'system', true],
    ['sent', 'answered', 'system', true],
    ['opened', 'answered', 'system', true],
    ['opened', 'quiet', 'system', true],
    ['quiet', 'answered', 'system', true],
    ['sent', 'opened', 'user', false],
    ['draft', 'opened', 'system', false],
    ['draft', 'answered', 'system', false],
    ['answered', 'quiet', 'system', false],
    ['draft', 'closed', 'user', true],
    ['answered', 'closed', 'user', true],
    ['sent', 'closed', 'system', false],
    ['closed', 'draft', 'user', false],
    ['closed', 'sent', 'user', false],
  ] as const)('%s → %s by %s: %s', (from, to, actor, expected) => {
    expect(canMove(from, to, actor)).toBe(expected);
  });
});

describe('Scenario: A draft names only open claims', () => {
  it("Sara's two open claims, on Cost and reliability and Arabic NLP, and nothing else", () => {
    const sara = [
      item('merchant', 'corroborated', 'c-llm'),
      item('cost', 'claim', 'c-cost'),
      item('arabic', 'awaiting-defence', 'c-arabic'),
      item('serve', 'submitted', 'c-python'),
      item('elsewhere', 'claim', 'c-cost', 'another-job'),
    ];
    expect(openClaims(JOB, sara)).toEqual([
      { competencyId: 'c-cost', itemId: 'cost', claim: 'excerpt cost' },
      { competencyId: 'c-arabic', itemId: 'arabic', claim: 'excerpt arabic' },
    ]);
  });

  it('one line per competency: a second claim on the same competency adds none', () => {
    expect(openClaims(JOB, [item('a', 'claim', 'c-cost'), item('b', 'claim', 'c-cost')])).toHaveLength(1);
  });

  // SAFETY: mutation check: removed `item.limit !== CV_ROLE_LIMIT` from openClaims -> this test failed
  it("a CV role line is not asked for: its competency's line is the work claim below it (AIV-P1-173)", () => {
    const role = 'Role listed on the CV; a job held, not work to inspect.';
    const hessa = [
      item('qa-role', 'claim', 'c-tests', JOB, role),
      item('checkout-suite', 'claim', 'c-tests'),
      item('only-role', 'claim', 'c-exploratory', JOB, role),
    ];
    expect(openClaims(JOB, hessa)).toEqual([
      { competencyId: 'c-tests', itemId: 'checkout-suite', claim: 'excerpt checkout-suite' },
    ]);
  });

  it('Hessa, with no open claims, has nothing to request', () => {
    expect(openClaims(JOB, [item('checkout', 'corroborated', 'c-tests')])).toEqual([]);
  });
});

describe('Scenario: A claim that maps to two competencies is asked once (AIV-P1-172)', () => {
  const RAG = 'Built and run the retrieval-augmented support assistant…';
  const items = [
    { competencyId: 'c-llm', itemId: 'huda-rag', claim: RAG },
    { competencyId: 'c-arabic', itemId: 'huda-arabic', claim: 'Bilingual Arabic evaluation.' },
    { competencyId: 'c-search', itemId: 'huda-rag', claim: RAG },
  ];

  it('one item per claim sentence, naming every competency, in the request order', () => {
    expect(claimGroups(items)).toEqual([
      { itemId: 'huda-rag', claim: RAG, competencyIds: ['c-llm', 'c-search'] },
      { itemId: 'huda-arabic', claim: 'Bilingual Arabic evaluation.', competencyIds: ['c-arabic'] },
    ]);
    // Two stored items with the same sentence are still one ask.
    expect(
      claimGroups([
        { competencyId: 'c-llm', itemId: 'huda-rag', claim: RAG },
        { competencyId: 'c-search', itemId: 'other', claim: RAG },
      ]),
    ).toHaveLength(1);
  });

  it("the candidate's one answer is saved for each of the claim's competencies, so the request is answered whole", () => {
    const given = [
      answer('c-llm', { link: 'https://work.credalent.example/rag' }),
      answer('c-arabic', { interview: true }),
    ];
    const spread = spreadAnswers(items, given);
    expect(spread.map((a) => [a.competencyId, a.link])).toEqual([
      ['c-llm', 'https://work.credalent.example/rag'],
      ['c-search', 'https://work.credalent.example/rag'],
      ['c-arabic', null],
    ]);
    expect(answeredAll(items, spread)).toBe(true);
    // An answer against a claim's second competency is not spread: answersFor refuses it given twice.
    expect(answersFor(items, spreadAnswers(items, [...given, answer('c-search')]))).toBeNull();
  });
});

describe('Scenario: Default follow-up policy', () => {
  it('follows up automatically after 2 days, at most twice', () => {
    expect(DEFAULT_FOLLOW_UP).toEqual({ afterDays: 2, maxCount: 2 });
  });

  it("the workspace's settings give the policy, capped at the database's two reminders (AIV-P1-107)", () => {
    expect(followUpPolicy({ evidenceFollowUpAfterDays: 3, evidenceFollowUpMax: 1 })).toEqual({
      afterDays: 3,
      maxCount: 1,
    });
    expect(followUpPolicy({ evidenceFollowUpAfterDays: 7, evidenceFollowUpMax: 3 })).toEqual({
      afterDays: 7,
      maxCount: 2,
    });
    expect(followUpPolicy({ evidenceFollowUpAfterDays: 2, evidenceFollowUpMax: 0 })).toEqual({
      afterDays: 2,
      maxCount: 0,
    });
  });
});

const answer = (competencyId: string, over: Partial<PortalAnswer> = {}): PortalAnswer => ({
  competencyId,
  link: null,
  fileId: null,
  interview: false,
  ...over,
});

describe('the upload portal (AIV-P1-041)', () => {
  const at = new Date('2026-11-28T10:00:00Z');
  const later = new Date('2026-12-28T10:00:00Z');
  const items = [{ competencyId: 'c1' }, { competencyId: 'c2' }];

  // SAFETY: mutation check: dropped the expiry comparison from portalOpen -> this test failed
  it('Scenario: Expired or wrong link: a link opens only within its days, while the request waits for an answer', () => {
    expect(portalOpen('sent', later, at)).toBe(true);
    expect(portalOpen('opened', later, at)).toBe(true);
    expect(portalOpen('quiet', later, at)).toBe(true);
    expect(portalOpen('sent', at, at)).toBe(false);
    for (const status of ['draft', 'answered', 'closed'] as const) expect(portalOpen(status, later, at)).toBe(false);
  });

  // SAFETY: mutation check: answersFor returned the answers unchecked -> this test failed
  it("keeps answers only for the request's own items, once each", () => {
    expect(answersFor(items, [answer('c1'), answer('c2')])).toHaveLength(2);
    expect(answersFor(items, [answer('c3')])).toBeNull();
    expect(answersFor(items, [answer('c1'), answer('c1')])).toBeNull();
  });

  it('Scenario: Choosing to discuss in the interview: that item needs no link or file; every other needs one', () => {
    const interview = answer('c1', { interview: true });
    expect(answeredAll(items, [interview, answer('c2', { link: 'https://work.credalent.example/eval' })])).toBe(true);
    expect(answeredAll(items, [interview, answer('c2', { fileId: 'f1' })])).toBe(true);
    expect(answeredAll(items, [interview, answer('c2')])).toBe(false);
    expect(answeredAll(items, [interview])).toBe(false);
  });

  // AIV-P1-210: the listed-profile item, keyed by its expansion id, takes a link or the interview choice, never a file.
  it('splits the listed-profile answer from the claim answers, once and with no file', () => {
    const repo = answer('e1', { link: 'https://github.com/maria-santos-credalent-example/rag-eval-harness' });
    expect(splitProfileAnswer('e1', [answer('c1'), repo])).toEqual({ claims: [answer('c1')], profile: repo });
    expect(splitProfileAnswer('e1', [answer('c1')])).toEqual({ claims: [answer('c1')], profile: null });
    // No profile item on the request: an answer keyed e1 stays with the claims, where answersFor refuses it.
    expect(splitProfileAnswer(null, [repo])).toEqual({ claims: [repo], profile: null });
    expect(splitProfileAnswer('e1', [repo, repo])).toBeNull();
    expect(splitProfileAnswer('e1', [answer('e1', { fileId: 'f1' })])).toBeNull();
  });

  it('Scenario Outline: the listed-profile slot is answered by a link or the interview choice, not left empty', () => {
    const only = [{ competencyId: 'e1' }];
    expect(answeredAll(only, [])).toBe(false);
    expect(answeredAll(only, [answer('e1')])).toBe(false);
    expect(answeredAll(only, [answer('e1', { link: 'https://github.com/x-credalent-example/repo' })])).toBe(true);
    expect(answeredAll(only, [answer('e1', { interview: true })])).toBe(true);
  });

  // SAFETY: mutation check: dropped the note check from answersFor -> this test failed (a 2,001-character note kept)
  it('Scenario: The upload page note (AIV-P1-286): a note answers an item; it is kept trimmed, 1 to 2,000 characters', () => {
    expect(answeredAll(items, [answer('c1', { note: 'I built it.' }), answer('c2', { interview: true })])).toBe(true);
    expect(answersFor(items, [answer('c1', { note: 'x'.repeat(2000) })])).toHaveLength(1);
    expect(answersFor(items, [answer('c1', { note: 'x'.repeat(2001) })])).toBeNull();
    expect(answersFor(items, [answer('c1', { note: ' padded ' })])).toBeNull();
    expect(answersFor(items, [answer('c1', { note: '' })])).toBeNull();
    // The listed profile takes no note.
    expect(splitProfileAnswer('e1', [answer('e1', { note: 'My repo.' })])).toBeNull();
  });

  it('notesOf: each note once, with every competency it was given for', () => {
    expect(
      notesOf([
        answer('c1', { note: 'Same.' }),
        answer('c2', { note: 'Same.' }),
        answer('c3'),
        answer('c4', { note: null }),
      ]),
    ).toEqual([{ note: 'Same.', competencyIds: ['c1', 'c2'] }]);
  });
});

// AIV-P1-040: the follow-up slots of a sent request.
describe('followUpStep', () => {
  it('reminds twice under the default policy, flags quiet after, then does nothing', () => {
    expect([1, 2, 3, 4].map((slot) => followUpStep(DEFAULT_FOLLOW_UP.maxCount, slot))).toEqual([
      'remind',
      'remind',
      'quiet',
      null,
    ]);
  });

  it('with follow-up off, the first slot flags quiet and nothing reminds', () => {
    expect([1, 2].map((slot) => followUpStep(0, slot))).toEqual(['quiet', null]);
  });

  it('falls due every interval from the send: 12, 14 and 16 Nov for a request sent on 10 Nov', () => {
    const sentAt = new Date('2026-11-10T09:00:00.000Z');
    expect([1, 2, 3].map((slot) => followUpDueAt(sentAt, 2, slot).toISOString().slice(0, 10))).toEqual([
      '2026-11-12',
      '2026-11-14',
      '2026-11-16',
    ]);
  });
});

const a = (competencyId: string, over: Partial<PortalAnswer> = {}): PortalAnswer => ({
  competencyId,
  link: null,
  fileId: null,
  interview: false,
  ...over,
});

describe('submissionsOf (AIV-P1-042)', () => {
  it('reads each file and link once, with every competency it was given for, and lists what waits for the interview', () => {
    const { sent, deferred } = submissionsOf([
      a('c-cost', { fileId: 'f1', link: 'https://work.credalent.example/sara/cost' }),
      a('c-llm', { fileId: 'f1' }),
      a('c-arabic', { interview: true }),
    ]);
    expect(sent).toEqual([
      { fileId: 'f1', link: null, competencyIds: ['c-cost', 'c-llm'] },
      { fileId: null, link: 'https://work.credalent.example/sara/cost', competencyIds: ['c-cost'] },
    ]);
    expect(deferred).toEqual(['c-arabic']);
  });
});
