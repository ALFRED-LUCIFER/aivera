import { describe, expect, it } from 'vitest';
import { interviewAction, neighbours, offers } from './actions.ts';

// AIV-P1-165 §11, §12 and AIV-P1-264: what the summary offers, Previous / Next and "Start interview".
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const may = { choose: true, pack: true };

describe('offers', () => {
  it.each([
    ['new', { score: {} }, { invite: true, shortlist: true }],
    ['first_pass_done', { score: null }, { invite: true, shortlist: false }],
    ['interview', { score: {} }, { invite: false, shortlist: true }],
    // A pack holds each member's assessment, so an unscored candidate has nothing to add yet.
    ['interview', { score: null }, { invite: false, shortlist: false }],
    ['new', { score: {}, inPack: true }, { invite: true, shortlist: false }],
    // The hiring owner's decision stands: neither chosen again nor added again.
    ['round2_shortlist', { score: {} }, { invite: false, shortlist: false }],
    ['not_advanced', { score: {} }, { invite: false, shortlist: false }],
  ] as const)('stage %s %j -> %j', (stage, rest, expected) => {
    expect(offers({ stage, ...rest }, may)).toEqual(expected);
  });

  it('a member who may take neither action is offered neither', () => {
    expect(offers({ stage: 'new', score: {} }, { choose: false, pack: false })).toEqual({
      invite: false,
      shortlist: false,
    });
  });

  it('a candidate the ranking does not list is offered neither', () => {
    expect(offers(undefined, may)).toEqual({ invite: false, shortlist: false });
  });
});

describe('neighbours', () => {
  const rows = [{ personId: 'a' }, { personId: 'b' }, { personId: 'c' }];

  it('follows the ranking order', () => {
    expect(neighbours(rows, 'b', JOB)).toEqual({
      previous: `/app/candidates/a?job=${JOB}`,
      next: `/app/candidates/c?job=${JOB}`,
    });
  });

  it('has no Previous at the top, no Next at the bottom, and neither when not listed', () => {
    expect(neighbours(rows, 'a', JOB).previous).toBeNull();
    expect(neighbours(rows, 'c', JOB).next).toBeNull();
    expect(neighbours(rows, 'z', JOB)).toEqual({ previous: null, next: null });
  });
});

describe('interviewAction', () => {
  it.each([
    ['to_schedule', 'start'],
    ['scheduled', 'start'],
    ['in_progress', 'open'],
    ['scorecard_due', 'open'],
  ] as const)('%s -> %s', (status, kind) => {
    expect(interviewAction({ interview: { id: 'i1', status } })).toEqual({ kind, interviewId: 'i1' });
  });

  it('offers nothing with no interview, or once it is completed or cancelled', () => {
    expect(interviewAction({})).toBeNull();
    expect(interviewAction(undefined)).toBeNull();
    expect(interviewAction({ interview: { id: 'i1', status: 'completed' } })).toBeNull();
    expect(interviewAction({ interview: { id: 'i1', status: 'cancelled' } })).toBeNull();
  });
});
