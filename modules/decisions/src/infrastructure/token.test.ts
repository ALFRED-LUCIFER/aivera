import { describe, expect, it } from 'vitest';
import { shareToken } from '../application/shares.ts';
import { hashToken, newToken } from './token.ts';

// AIV-P2-013 "Token is not guessable or stored in plain".
describe('client link token', () => {
  it('carries 256 random bits as base64url, which the link parser accepts', () => {
    const { token } = newToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(shareToken.safeParse(token).success).toBe(true);
  });

  it('is fresh each time', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => newToken().token));
    expect(tokens.size).toBe(1000);
  });

  it('is stored only as its SHA-256, which does not contain the token', () => {
    const { token, hash } = newToken();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashToken(token));
    expect(hash).not.toContain(token);
  });
});
