import { describe, expect, it } from 'vitest';
import { afterConfirm, pageContextOf, type Turn } from './assistant.ts';

const JOB = '0190d4a2-0000-7000-8000-0000000000a1';
const SARA = '0190d4a2-0000-7000-8000-0000000000c1';
const PACK = '0190d4a2-0000-7000-8000-0000000000e1';
const INTERVIEW = '0190d4a2-0000-7000-8000-0000000000d1';

describe('the page context of each recruiter page (AIV-P2-029)', () => {
  it.each([
    ['/app', null, { page: 'desk' }],
    ['/app/inbox', null, { page: 'inbox' }],
    ['/app/jobs', null, { page: 'jobs' }],
    ['/app/jobs/new', null, { page: 'job_new' }],
    [`/app/jobs/${JOB}`, null, { page: 'job', jobId: JOB }],
    [`/app/jobs/${JOB}/candidates`, null, { page: 'candidates', jobId: JOB }],
    [`/app/jobs/${JOB}/rubric`, null, { page: 'rubric', jobId: JOB }],
    [`/app/jobs/${JOB}/evidence`, null, { page: 'evidence', jobId: JOB }],
    [`/app/jobs/${JOB}/import/sheet`, null, { page: 'import', jobId: JOB }],
    [`/app/jobs/${JOB}/calibrate`, null, { page: 'calibrate', jobId: JOB }],
    [`/app/jobs/${JOB}/compare`, null, { page: 'compare', jobId: JOB }],
    [`/app/jobs/${JOB}/packs/${PACK}`, null, { page: 'pack', jobId: JOB, packId: PACK }],
    [`/app/candidates/${SARA}`, JOB, { page: 'candidate', candidateId: SARA, jobId: JOB }],
    ['/app/candidates', null, { page: 'people' }],
    ['/app/pool', null, { page: 'pool' }],
    ['/app/interviews', null, { page: 'interviews' }],
    [`/app/interviews/${INTERVIEW}/live`, null, { page: 'interview', interviewId: INTERVIEW }],
    ['/app/packs', null, { page: 'packs' }],
    ['/app/value', null, { page: 'value' }],
    ['/app/settings/members', null, { page: 'settings' }],
  ])('%s', (path, job, context) => {
    expect(pageContextOf(path, job)).toEqual(context);
  });

  it('passes on only id-shaped ids: the server checks each against the workspace', () => {
    expect(pageContextOf('/app/candidates/not-an-id', 'x')).toEqual({ page: 'candidate' });
  });
});

describe('a confirmed preview (AIV-P2-030)', () => {
  const preview = {
    proposalId: 'p1',
    type: 'move_stage',
    candidateName: 'Sara Al Qahtani',
    fromRound: 1,
    toRound: 2,
    questions: 2,
  } as const;
  const turn: Turn = {
    id: 1,
    question: 'Move Sara to Round 2',
    answer: 'thinking',
    previews: [{ preview, outcome: null }],
    skipped: [],
  };

  it('is marked applied', () => {
    expect(afterConfirm(turn, 'p1', { status: 'applied' }).previews).toEqual([{ preview, outcome: 'applied' }]);
  });

  it('when stale, is marked so and followed by the new preview, or by why there is none', () => {
    const fresh = { ...preview, proposalId: 'p2' };
    expect(afterConfirm(turn, 'p1', { status: 'stale', preview: fresh, skipped: null }).previews).toEqual([
      { preview, outcome: 'stale' },
      { preview: fresh, outcome: null },
    ]);
    const skipped = { candidateName: 'Sara Al Qahtani', reason: 'next_round_planned' } as const;
    expect(afterConfirm(turn, 'p1', { status: 'stale', preview: null, skipped }).skipped).toEqual([skipped]);
  });

  it('expired or gone, is marked expired', () => {
    expect(afterConfirm(turn, 'p1', { status: 'expired' }).previews[0]?.outcome).toBe('expired');
    expect(afterConfirm(turn, 'p1', { status: 'not_found' }).previews[0]?.outcome).toBe('expired');
  });
});
