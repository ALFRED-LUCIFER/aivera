import { CandidateError } from '@credalent/candidates';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addNote, deleteNote } from './notes.ts';

// AIV-P1-208: the notes actions. The candidates module is replaced; its job scope, author check, audit and row-level
// security are proven against PostgreSQL in tests/integration/src/candidate-notes.test.ts.
const CANDIDATE = '0190d4a2-0000-7000-8000-0000000000a1';
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const NOTE = '0190d4a2-0000-7000-9000-0000000010aa';
const BODY = 'Phone screen: available from January.';
const ctx = {};
const candidates = vi.hoisted(() => ({ addNote: vi.fn(), deleteNote: vi.fn() }));
const logged = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('@/server/people', () => ({ getCandidates: () => candidates }));
vi.mock('@credalent/observability', () => ({ log: logged }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: object) => unknown) => ({ value: await fn(ctx) }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  notFound: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  },
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  candidates.addNote.mockResolvedValue({ noteId: NOTE });
});

describe('the notes actions', () => {
  it('adds the trimmed note for the candidate on the job', async () => {
    expect(await addNote({ candidateId: CANDIDATE, jobId: JOB, body: ` ${BODY} ` })).toEqual({ ok: true });
    expect(candidates.addNote).toHaveBeenCalledWith(ctx, { candidateId: CANDIDATE, jobId: JOB, body: BODY });
  });

  it('refuses a 2,001-character note before anything runs', async () => {
    expect(await addNote({ candidateId: CANDIDATE, jobId: JOB, body: 'a'.repeat(2001) })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(candidates.addNote).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: logged `body` with the ids -> this test failed
  it('logs opaque ids only: never the note text, added, refused or failed (AGENTS.md 1.2)', async () => {
    await addNote({ candidateId: CANDIDATE, jobId: JOB, body: BODY });
    candidates.addNote.mockRejectedValueOnce(new Error(`${BODY} could not be saved`));
    await addNote({ candidateId: CANDIDATE, jobId: JOB, body: BODY });
    await deleteNote({ noteId: NOTE });
    const lines = JSON.stringify([...logged.info.mock.calls, ...logged.error.mock.calls]);
    expect(lines).toContain(CANDIDATE);
    expect(lines).toContain(NOTE);
    expect(lines).not.toMatch(/Phone|January/);
  });

  // SAFETY: mutation check: dropped `if (error instanceof ForbiddenError) forbidden()` -> this test failed ('failed')
  it('a member the module refuses (another job, or not the author) gets the 403 page', async () => {
    candidates.addNote.mockRejectedValueOnce(new ForbiddenError());
    await expect(addNote({ candidateId: CANDIDATE, jobId: JOB, body: BODY })).rejects.toThrow('403');
    candidates.deleteNote.mockRejectedValueOnce(new ForbiddenError());
    await expect(deleteNote({ noteId: NOTE })).rejects.toThrow('403');
  });

  it("another workspace's candidate or a deleted note is not found", async () => {
    candidates.addNote.mockRejectedValueOnce(new CandidateError('person_not_found'));
    await expect(addNote({ candidateId: CANDIDATE, jobId: JOB, body: BODY })).rejects.toThrow('404');
    candidates.deleteNote.mockRejectedValueOnce(new CandidateError('note_not_found'));
    await expect(deleteNote({ noteId: NOTE })).rejects.toThrow('404');
  });

  it('a note with no job is refused before anything runs', async () => {
    expect(await addNote({ candidateId: CANDIDATE, body: BODY })).toEqual({ ok: false, error: 'invalid' });
    expect(await deleteNote({ noteId: 'not-a-uuid' })).toEqual({ ok: false, error: 'invalid' });
    expect(candidates.addNote).not.toHaveBeenCalled();
    expect(candidates.deleteNote).not.toHaveBeenCalled();
  });
});
