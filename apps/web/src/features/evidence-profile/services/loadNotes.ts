import { getIdentity } from '@/server/auth';
import { getCandidates } from '@/server/people';
import { inActiveWorkspace } from '@/server/workspace';
import type { NoteRow } from '../domain/notes.ts';

/**
 * The Notes panel's notes for the candidate on the job (AIV-P1-208), newest first, each with its author's name. Read only
 * after the profile's own checks passed; `listNotes` authorises the job again (a member not granted it gets the 403 page).
 * Null with no workspace.
 */
export async function loadNotes(candidateId: string, jobId: string): Promise<NoteRow[] | null> {
  const result = await inActiveWorkspace(async (ctx) => {
    const notes = await getCandidates().listNotes(ctx, candidateId, jobId);
    // shortcut: one identity read per author, as the members page does; a batch read in identity once notes grow.
    const authors = new Map(
      await Promise.all(
        [...new Set(notes.map((n) => n.authorUserId))].map(
          async (id) => [id, (await getIdentity().getUser(id, ctx))?.displayName ?? null] as const,
        ),
      ),
    );
    return notes.map((n): NoteRow => ({
      id: n.id,
      body: n.body,
      authorName: authors.get(n.authorUserId) ?? null,
      at: n.createdAt.toISOString(),
      mine: n.authorUserId === ctx.userId,
    }));
  });
  return result && result.value;
}
