import { createHmac, timingSafeEqual } from 'node:crypto';
import { deriveKey } from './seal.ts';

// The signed "Ask us to delete your data" link every candidate email carries (AIV-P2-090, AGENTS.md 1.9). The token is
// the workspace and candidate ids as 32 raw bytes and their HMAC-SHA256, base64url: opaque ids only, never a name or
// address, and a key derived from the column key, so no new secret is needed.

export type DeleteLinks = {
  /** The token for one candidate of one workspace. */
  token(workspaceId: string, candidateId: string): string;
  /** The ids a token was signed for, or null for a token that is malformed, changed or signed with another key. */
  verify(token: string): { workspaceId: string; candidateId: string } | null;
};

const bytesOf = (uuid: string) => Buffer.from(uuid.replaceAll('-', ''), 'hex');
const uuidOf = (bytes: Buffer) => bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

export function createDeleteLinks(base64Key: string): DeleteLinks {
  const key = deriveKey(base64Key, 'credalent notifications delete link v1');
  const mac = (ids: Buffer) => createHmac('sha256', key).update(ids).digest();
  return {
    token(workspaceId, candidateId) {
      const ids = Buffer.concat([bytesOf(workspaceId), bytesOf(candidateId)]);
      if (ids.length !== 32) throw new Error('A delete link needs two uuids');
      return Buffer.concat([ids, mac(ids)]).toString('base64url');
    },
    verify(token) {
      const raw = Buffer.from(token, 'base64url');
      // Re-encoding refuses a token that decodes the same but is spelled differently (the last character's spare bits).
      if (raw.length !== 64 || raw.toString('base64url') !== token) return null;
      const ids = raw.subarray(0, 32);
      // SAFETY: mutation check: skip the HMAC verification -> "refuses a token with one character changed" failed
      if (!timingSafeEqual(raw.subarray(32), mac(ids))) return null;
      return { workspaceId: uuidOf(ids.subarray(0, 16)), candidateId: uuidOf(ids.subarray(16)) };
    },
  };
}
