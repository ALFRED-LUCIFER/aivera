import { describe, expect, it } from 'vitest';
import { createDeleteLinks } from './deleteLink.ts';

// AIV-P2-090: the signed delete-data link. Synthetic ids only.
const KEY = Buffer.from('test-only-not-a-secret-32-bytes!').toString('base64');
const OTHER_KEY = Buffer.from('another-test-only-key-32-bytes!!').toString('base64');
const W1 = '0190d4a2-0000-7000-8000-000000000001';
const W2 = '0190d4a2-0000-7000-8000-000000000002';
const SARA = '0190d4a2-0000-7000-9000-0000000000aa';

describe('delete-data link', () => {
  const links = createDeleteLinks(KEY);

  it('verifies to the workspace and candidate it was signed for, and carries neither id in clear', () => {
    const token = links.token(W1, SARA);
    expect(token).toMatch(/^[\w-]{86}$/);
    expect(token).not.toContain(SARA);
    expect(token).not.toContain(SARA.replaceAll('-', ''));
    expect(links.verify(token)).toEqual({ workspaceId: W1, candidateId: SARA });
  });

  it('refuses a token with one character changed, wherever it is', () => {
    const token = links.token(W1, SARA);
    for (let i = 0; i < token.length; i++) {
      const changed = token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1);
      expect(links.verify(changed)).toBeNull();
    }
  });

  it('refuses a token signed with another key, one moved to another workspace, and junk', () => {
    expect(links.verify(createDeleteLinks(OTHER_KEY).token(W1, SARA))).toBeNull();
    const raw = Buffer.from(links.token(W1, SARA), 'base64url');
    Buffer.from(W2.replaceAll('-', ''), 'hex').copy(raw, 0);
    expect(links.verify(raw.toString('base64url'))).toBeNull();
    expect(links.verify('')).toBeNull();
    expect(links.verify('not a token')).toBeNull();
  });
});
