import { createHash, randomBytes } from 'node:crypto';

// The client link's token (AIV-P2-013): 32 random bytes (256 bits), base64url; only its SHA-256 is ever stored.
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}
