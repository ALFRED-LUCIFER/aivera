import { PackError } from '@credalent/decisions';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setMemberFacts, setPackNote } from './packFacts.ts';

// AIV-P1-174: the actions behind "Note for the hiring owner" and "Add what you know". Decisions is replaced; its checks
// are proven against PostgreSQL in tests/integration/src/decisions.test.ts. Synthetic cast and ids only.
const id = (n: number) => `0190d4a2-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [PACK, SARA] = [id(2), id(21)];
const NOTE = 'Sara and Arjun are both free next week. Huda needs a Sunday slot.';
const FACTS = {
  notice: 30,
  salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'AED' },
  location: 'Dubai',
  languages: ['English', 'Arabic'],
  availability: 'Weekdays after 4 pm',
};
const decisions = { setPackNote: vi.fn(), setMemberFacts: vi.fn() };
const log = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('@credalent/observability', () => ({ log }));
vi.mock('@/server/decisions', () => ({ getDecisions: () => decisions }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (ctx: object) => unknown) => ({ value: await fn({}) }),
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

const facts = (over: Record<string, unknown> = {}) => ({
  packId: PACK,
  candidateId: SARA,
  facts: { ...FACTS, ...over },
});

beforeEach(() => {
  vi.clearAllMocks();
  decisions.setPackNote.mockResolvedValue(undefined);
  decisions.setMemberFacts.mockResolvedValue(undefined);
});

describe('setPackNote and setMemberFacts', () => {
  it('saves the trimmed note and the facts through the decisions contract', async () => {
    expect(await setPackNote({ packId: PACK, note: ` ${NOTE} ` })).toEqual({ ok: true });
    expect(decisions.setPackNote).toHaveBeenCalledWith({}, PACK, NOTE);
    expect(await setMemberFacts(facts())).toEqual({ ok: true });
    expect(decisions.setMemberFacts).toHaveBeenCalledWith({}, PACK, SARA, FACTS);
  });

  it.each([
    [
      { salary: { minMinor: 4_500_000, maxMinor: 3_500_000, currency: 'AED' } },
      'facts.salary.maxMinor',
      'decisionPack.facts.salary.range',
    ],
    [
      { salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'EUR' } },
      'facts.salary.currency',
      'decisionPack.facts.salary.currency',
    ],
    [
      { salary: { minMinor: 3_500_000.5, maxMinor: 4_500_000, currency: 'AED' } },
      'facts.salary.minMinor',
      'decisionPack.facts.salary.range',
    ],
    [{ notice: 200 }, 'facts.notice', 'decisionPack.facts.notice.range'],
    [{ languages: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, 'facts.languages', 'decisionPack.facts.languages.max'],
  ])(
    'Scenario Outline: refuses %o naming the field and its message, never the value, and stores nothing',
    async (over, field, message) => {
      const result = await setMemberFacts(facts(over));
      expect(result).toEqual({ ok: false, error: 'invalid', field, message });
      expect(JSON.stringify(result)).not.toMatch(/Dubai|EUR|4500000|3500000/);
      expect(decisions.setMemberFacts).not.toHaveBeenCalled();
    },
  );

  it('refuses a note of 1,001 characters with decisionPack.note.max', async () => {
    expect(await setPackNote({ packId: PACK, note: 'x'.repeat(1001) })).toEqual({
      ok: false,
      error: 'invalid',
      field: 'note',
      message: 'decisionPack.note.max',
    });
    expect(decisions.setPackNote).not.toHaveBeenCalled();
  });

  it('Scenario Outline: a refused member gets the 403 page; another workspace’s pack is not found', async () => {
    decisions.setPackNote.mockRejectedValueOnce(new ForbiddenError());
    await expect(setPackNote({ packId: PACK, note: NOTE })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    decisions.setMemberFacts.mockRejectedValueOnce(new ForbiddenError());
    await expect(setMemberFacts(facts())).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    decisions.setMemberFacts.mockRejectedValueOnce(new PackError('pack_not_found'));
    await expect(setMemberFacts(facts())).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
  });

  // SAFETY: mutation check: logged the facts with the pack id in save() -> this test failed (Dubai in the log line)
  it('Scenario: Candidate values never leave the database: a database error is "failed", logged by ids and error name only', async () => {
    decisions.setMemberFacts.mockRejectedValueOnce(
      Object.assign(new Error(`insert failed: Dubai, AED`), { name: 'DbQueryError' }),
    );
    decisions.setPackNote.mockRejectedValueOnce(new Error(`insert failed: ${NOTE}`));
    expect(await setMemberFacts(facts())).toEqual({ ok: false, error: 'failed' });
    expect(await setPackNote({ packId: PACK, note: NOTE })).toEqual({ ok: false, error: 'failed' });
    expect(log.error).toHaveBeenCalledWith(
      { area: 'decisions', packId: PACK, 'error.type': 'DbQueryError' },
      'member facts not saved',
    );
    expect(JSON.stringify(log.error.mock.calls)).not.toMatch(/Dubai|AED|Weekdays after 4 pm|Sunday/);
  });
});
