import { JOIN_TIMES_MAX, type TimeRange } from '@credalent/decisions';
import type { Accent } from '@/features/branding/domain/branding.ts';
import { zonedToUtc } from '@/features/interviews/domain/schedule.ts';
import type { ClientView } from './pack.ts';
import { simpleViewOf, type ShortlistMember } from './send.ts';

// AIV-P1-269: the client's shortlist page in Simple mode (board S.7). Pure: what the page shows, from the view stored
// with the link, never read live; the choices the client sends, and how many are decided.

/**
 * "I'll join the interview" and "Times that suit me" with an Interview answer (AIV-P1-282), as typed: each time a date and
 * a from and to time in the page's time zone.
 */
export type JoinDraft = { willJoin: boolean; times: { date: string; from: string; to: string }[] };
export const emptyJoin = (): JoinDraft => ({ willJoin: false, times: [{ date: '', from: '', to: '' }] });

/**
 * The times of a draft as UTC instants, as they are sent and stored: a time missing a part, or ending before it starts,
 * is left out; none when the client will not join.
 */
export function joinRanges(draft: JoinDraft, timeZone: string): TimeRange[] {
  if (!draft.willJoin) return [];
  return draft.times
    .flatMap(({ date, from, to }) => {
      const start = zonedToUtc(date, from, timeZone);
      const end = zonedToUtc(date, to, timeZone);
      return start && end && end > start ? [{ start: start.toISOString(), end: end.toISOString() }] : [];
    })
    .slice(0, JOIN_TIMES_MAX);
}

/** The three answers the page offers, as the decisions module stores them: Not now is `hold`. `pass` is no longer offered. */
export const PAGE_CHOICES = ['interview', 'hold', 'question'] as const;

/** The client's page as it draws: the stored view's figures, or for a link shared before AIV-P1-268, derived from it. */
export type ClientPage = {
  workspace: string;
  accent: Accent;
  /** "Shortlist for Falcon Pay": the name the recruiter gave the client. */
  client: string | null;
  job: string;
  location: string | null;
  /** Null on links shared before AIV-P1-268: "3 people worth interviewing" alone. */
  applicants: number | null;
  answerBy: string | null;
  /** "Layla Haddad, your recruiter"; null on links shared before AIV-P1-268. */
  recruiter: string | null;
  note: string | null;
  members: ShortlistMember[];
};

/**
 * The page from the stored view. A link shared before AIV-P1-268 has no Simple part: its match is the snapshot's backed
 * score, its verified share "not yet available", and its skills at the level come from the levels it was shared with.
 */
export function clientPageOf(view: ClientView): ClientPage {
  const { simple } = view;
  const of = view.competencies?.length ?? 0;
  // The stored figures by name only, so only what the board draws is drawn. The guard against a contact detail in the
  // view itself is `raw_data_in_view` when the link is made (decisions module).
  const members: ShortlistMember[] = simple
    ? simpleViewOf(simple, simple.members).members
    : view.members.map((m) => ({
        candidateId: m.candidateId,
        name: m.name,
        match: m.backedScore,
        verified: null,
        atLevel: { met: m.levels?.filter((r) => r.proven >= r.needed).length ?? 0, of },
        strengths: [],
        gap: null,
      }));
  return {
    workspace: view.workspace,
    accent: view.accent,
    // The agency client the job is for; links shared before it, or in-house, name the recipient as the preview did.
    client: simple?.client ?? view.preparedFor,
    job: view.job,
    location: simple?.location ?? null,
    applicants: simple?.applicants ?? null,
    answerBy: simple?.answerBy ?? null,
    recruiter: simple?.recruiter || null,
    note: view.note,
    members,
  };
}

/** Who still needs a Question's text: a question is sent with what the client asks. */
export const needsText = (
  ids: readonly string[],
  choices: Readonly<Record<string, string | undefined>>,
  text: Readonly<Record<string, string>>,
) => ids.filter((id) => choices[id] === 'question' && !text[id]?.trim());

/** "N of M decided": a person counts once chosen, a Question once it has its text. */
export const decidedCount = (
  ids: readonly string[],
  choices: Readonly<Record<string, string | undefined>>,
  text: Readonly<Record<string, string>>,
) => ids.filter((id) => choices[id] && !needsText([id], choices, text).length).length;
