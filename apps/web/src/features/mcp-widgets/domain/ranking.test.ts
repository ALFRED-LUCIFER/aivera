import { describe, expect, it } from 'vitest';
import { firstPage, withNextPage } from './ranking.ts';

// AIV-P1-238: the ranking widget's view model from get_ranking's structured content. Synthetic cast only.

const JOB = '8c0e1a64-3a0e-4c1e-9a55-1f3d2b7c9e01';
const row = (rank: number, backed: number) => ({
  candidateId: `00000000-0000-4000-8000-${String(rank).padStart(12, '0')}`,
  name: `Candidate ${rank}`,
  rank,
  score: {
    backed,
    upTo: backed + 10,
    text: `${backed} of 100 backed by evidence · up to ${backed + 10} if claims hold`,
  },
  reason: null,
  gaps: [],
  link: `https://app.credalent.example/app/candidates/${rank}?job=${JOB}`,
});
const page = (from: number, count: number, total: number, next?: string) => ({
  jobId: JOB,
  basis: 'observed',
  total,
  candidates: Array.from({ length: count }, (_, i) => row(from + i, Math.max(0, 90 - (from + i) * 4))),
  ...(next && { nextCursor: next }),
  summary: 'ignored',
});

describe('the ranking view model', () => {
  it('takes the first page in rank order with its cursor', () => {
    const view = firstPage(page(1, 20, 25, '20'));
    expect(view?.rows.map((r) => r.rank)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(view?.nextCursor).toBe('20');
    expect(view?.basis).toBe('observed');
  });

  // SAFETY: mutation check: withNextPage kept rows with a backed score above 10 -> this test failed (rows 21 to 25 cut)
  it('Scenario: Show more keeps lower-ranked candidates in view: the next page is appended, none cut for a low score', () => {
    const view = withNextPage(firstPage(page(1, 20, 25, '20')) ?? expect.fail(), page(21, 5, 25));
    expect(view.rows.map((r) => r.rank)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(view.rows.at(-1)?.score.backed).toBe(0);
    expect(view.nextCursor).toBeNull();
  });

  it('Scenario: Empty and not-yet-available: no candidates and the basis not yet available', () => {
    const view = firstPage({ jobId: JOB, basis: 'not_yet_available', total: 0, candidates: [], summary: '' });
    expect(view).toEqual({ jobId: JOB, basis: 'not-available', total: 0, rows: [], nextCursor: null, progress: null });
  });

  it('carries how many CVs are still being assessed, from the latest page', () => {
    const view = firstPage({
      ...page(1, 20, 25, '20'),
      progress: { stillAssessing: 3, received: 28, basis: 'observed' },
    });
    expect(view?.progress).toEqual({ stillAssessing: 3, received: 28 });
    const next = withNextPage(view ?? expect.fail(), {
      ...page(21, 5, 25),
      progress: { stillAssessing: 1, received: 28 },
    });
    expect(next.progress).toEqual({ stillAssessing: 1, received: 28 });
  });

  it('shows nothing for content that is not a ranking, and ignores a page for another job', () => {
    expect(firstPage({ jobs: [] })).toBeNull();
    const view = firstPage(page(1, 2, 2)) ?? expect.fail();
    expect(withNextPage(view, { ...page(3, 1, 3), jobId: '9c0e1a64-3a0e-4c1e-9a55-1f3d2b7c9e02' })).toBe(view);
  });
});
