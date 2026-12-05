import { chosenOrDecided, type Stage } from '@credalent/intake';
import type { InterviewStatus } from '@credalent/interviews';
import { profileHref } from './profile.ts';

// AIV-P1-165 §11 and §12: what a recruiter does next from one candidate's profile. Pure. The rows are the job's
// ranking as its page lists it, so "Previous" and "Next" walk the same order.

/** The part of a ranking row the profile's actions read. */
export type RankedRow = {
  personId: string;
  stage: Stage;
  /** Null until the candidate is assessed. */
  score: object | null;
  inPack?: true;
  interview?: { id: string; status: InterviewStatus };
};

/**
 * What the summary offers (AIV-P1-264, board S.4): "Invite to interview" (the choose preview) until the candidate is
 * chosen or decided on, and "Add to shortlist" (the add-to-pack preview) for an assessed candidate in no pack and not
 * decided on. Each only for a member who may take it; nothing for a candidate the ranking does not list.
 */
export function offers(
  row: Pick<RankedRow, 'stage' | 'score' | 'inPack'> | undefined,
  may: { choose: boolean; pack: boolean },
) {
  if (!row) return { invite: false, shortlist: false };
  // The hiring owner's decision stands: neither chosen again nor added again.
  const decided = chosenOrDecided(row.stage) && row.stage !== 'interview';
  return {
    invite: may.choose && !chosenOrDecided(row.stage),
    // A pack holds each member's assessment, so an unassessed candidate has nothing to add yet.
    shortlist: may.pack && Boolean(row.score) && !row.inPack && !decided,
  };
}

/** The profiles before and after this candidate's in the ranking's order; null at either end, or when not listed. */
export function neighbours(rows: readonly Pick<RankedRow, 'personId'>[], candidateId: string, jobId: string) {
  const at = rows.findIndex((row) => row.personId === candidateId);
  const href = (row: Pick<RankedRow, 'personId'> | undefined) => (row ? profileHref(row.personId, jobId) : null);
  return { previous: at > 0 ? href(rows[at - 1]) : null, next: at >= 0 ? href(rows[at + 1]) : null };
}

/**
 * The candidate's open interview, as the profile offers it: "Start interview" before it has started, "Open scorecard"
 * once it has. Null with no open interview.
 */
export function interviewAction(row: Pick<RankedRow, 'interview'> | undefined) {
  const interview = row?.interview;
  if (!interview) return null;
  if (interview.status === 'to_schedule' || interview.status === 'scheduled')
    return { kind: 'start' as const, interviewId: interview.id };
  if (interview.status === 'in_progress' || interview.status === 'scorecard_due')
    return { kind: 'open' as const, interviewId: interview.id };
  return null;
}

/** What the profile's header offers, as the page hands it to the browser. */
export type ProfileActions = {
  /** "Invite to interview", the one primary button, which opens the choose preview; null when not offered. */
  invite: (() => void) | null;
  /** "Add to shortlist", which opens the add-to-pack preview; null when not offered. */
  shortlist: (() => void) | null;
  /** "Start interview" (a button: it marks the interview started) or "Open scorecard" (a link). */
  interview: { kind: 'start'; pending: boolean; onStart: () => void } | { kind: 'open'; href: string } | null;
  /** "Request evidence" (AIV-P1-038), for admins and recruiters; it opens the request's preview, which sends nothing. */
  requestEvidence: (() => void) | null;
  /** My desk's "Step in": the button takes focus on arrival; opening it stays the person's step. */
  focusRequestEvidence?: boolean;
  previous: string | null;
  next: string | null;
};
