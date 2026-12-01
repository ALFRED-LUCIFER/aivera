import { CandidateError } from './person.ts';

// A team note on a candidate for one job (AIV-P1-208). Notes are not evidence: nothing that scores, ranks, builds a
// decision pack or calls the AI reads them.

/** The longest note, in characters after trimming; the `note_body_check` constraint holds the same limit. */
export const NOTE_MAX = 2000;

export type Note = {
  id: string;
  candidateId: string;
  jobId: string;
  authorUserId: string;
  body: string;
  createdAt: Date;
};

/** The trimmed body, or `CandidateError('note_body')` when it is empty or longer than `NOTE_MAX`. */
export function noteBody(raw: string): string {
  const body = raw.trim();
  // Code points, as PostgreSQL's char_length counts them, not UTF-16 units.
  if (!body || [...body].length > NOTE_MAX) throw new CandidateError('note_body');
  return body;
}
