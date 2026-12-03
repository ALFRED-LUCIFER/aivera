import { getDeleteLinks } from '@/server/notifications';
import { deleteToken } from '../domain/deleteData.ts';

/**
 * The ids a delete-data link was signed for (AIV-P2-090), or null for a malformed or changed link, or where no email
 * key is set. Records nothing: opening the page is not asking.
 */
export function verifyDeleteLink(token: unknown): { workspaceId: string; candidateId: string } | null {
  const parsed = deleteToken.safeParse(token);
  return (parsed.success && getDeleteLinks()?.verify(parsed.data)) || null;
}
