import { createDeleteLinks } from '@credalent/notifications/composition';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestDataDeletion } from './deleteData.ts';

// AIV-P2-090: the delete-data page's button. The signature is real; the database write is replaced (its RLS and audit
// are proven against PostgreSQL in tests/integration/src/candidates.test.ts). Synthetic ids.
const KEY = Buffer.from('test-only-not-a-secret-32-bytes!').toString('base64');
const W1 = '0190d4a2-0000-7000-8000-000000000001';
const SARA = '0190d4a2-0000-7000-9000-0000000000aa';
const record = vi.hoisted(() => vi.fn());
vi.mock('@/server/notifications', () => ({ getDeleteLinks: () => createDeleteLinks(KEY) }));
vi.mock('@/server/people', () => ({ recordCandidateDeletionRequest: record }));
vi.mock('./limit.ts', () => ({ deleteDataAllowed: async () => true }));
vi.mock('next/navigation', () => ({ unstable_rethrow: () => {} }));

beforeEach(() => vi.clearAllMocks());

describe('requestDataDeletion', () => {
  const token = createDeleteLinks(KEY).token(W1, SARA);

  it('Scenario: The candidate asks for her data to be deleted: recorded for her, in her workspace', async () => {
    record.mockResolvedValueOnce('recorded');
    expect(await requestDataDeletion(token)).toBe('recorded');
    expect(record).toHaveBeenCalledWith(W1, SARA);
  });

  it('Scenario: A changed link is refused and records nothing', async () => {
    const changed = (token[5] === 'A' ? 'B' : 'A').padStart(6, token.slice(0, 5)) + token.slice(6);
    // SAFETY: mutation check: skip the signature check in verifyDeleteLink -> this test failed (record was called)
    expect(await requestDataDeletion(changed)).toBe('invalid');
    expect(await requestDataDeletion('not-a-token')).toBe('invalid');
    expect(record).not.toHaveBeenCalled();
  });
});
