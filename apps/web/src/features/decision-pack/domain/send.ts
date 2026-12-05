import { calendarDate, NOTE_MAX, RECIPIENTS_MAX, hasDuplicateEmail } from '@credalent/decisions';
import { z } from 'zod';
import type { CandidateRow, Skill } from '@/features/ranking/domain/ranking.ts';
import {
  matchPercent,
  scored,
  strengths,
  gap,
  suggestion,
  verifiedPercent,
  type Strength,
  type Suggestion,
} from '@/features/ranking/domain/simple.ts';
import { recipientSchema, type PackLink } from './pack.ts';

// AIV-P1-268: "Send the shortlist" in Simple mode (board S.6). Pure: who is ticked by default, the answer-by days, and
// what the client's page carries per person, from Simple mode's shared rules (AIV-P1-263). A claim counts zero in the
// match and the verified share (AGENTS.md 1.6); a suggestion only orders attention (1.5).

/** "N of M skills at your level": the job's skills proven at or above the need, of all of them. A claim never counts. */
export const atLevel = (skills: readonly Skill[]) => ({
  met: skills.filter((s) => s.proven >= s.levelNeeded).length,
  of: skills.length,
});

/** One person as step 1 lists them and the client's page shows them: the shared rules' figures, never a contact. */
export type ShortlistMember = {
  candidateId: string;
  name: string | null;
  match: number;
  /** Null: nothing backed yet, "not yet available". */
  verified: number | null;
  atLevel: { met: number; of: number };
  strengths: Strength[];
  gap: string | null;
};

/** A ranked candidate as step 1 lists them, in rank order, with their suggestion. */
export type ShortlistRow = ShortlistMember & { suggestion: Suggestion };

export const shortlistRows = (rows: readonly CandidateRow[]): ShortlistRow[] =>
  scored(rows).map((r) => ({
    candidateId: r.personId,
    name: r.name,
    match: matchPercent(r.score),
    verified: verifiedPercent(r.score),
    atLevel: atLevel(r.score.skills),
    strengths: strengths(r.score.skills),
    gap: gap(r.score.skills),
    suggestion: suggestion(r.score),
  }));

/** Ticked by default: everyone suggested "Interview". A tick is a draft; nothing is shared until "Send". */
export const defaultTicks = (rows: readonly ShortlistRow[]) =>
  rows.filter((r) => r.suggestion === 'interview').map((r) => r.candidateId);

/** UAE working days: Saturday and Sunday off. */
const weekday = (isoDate: string) => ![0, 6].includes(new Date(`${isoDate}T12:00:00Z`).getUTCDay());
const nextDay = (isoDate: string) =>
  new Date(Date.parse(`${isoDate}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The workday counts offered for "Ask for an answer by". */
// shortcut: 2, 3 and 5 working days, Saturday and Sunday off, are the ticket's owner-confirmable proposal; read the
// workspace's working week from its settings once a pilot works another one.
const ANSWER_IN = [2, 3, 5] as const;

/** "Ask for an answer by": 2, 3 and 5 working days after today in the workspace's time zone, as YYYY-MM-DD. */
export function answerByChoices(now: Date, timeZone: string): string[] {
  const choices: string[] = [];
  let day = calendarDate(now, timeZone);
  for (let workdays = 0; choices.length < ANSWER_IN.length;) {
    day = nextDay(day);
    if (!weekday(day)) continue;
    workdays += 1;
    if ((ANSWER_IN as readonly number[]).includes(workdays)) choices.push(day);
  }
  return choices;
}

/**
 * What the client's page carries besides the pack's preview (AIV-P1-268, drawn by AIV-P1-269): the answer-by day, who
 * the recruiter is, the job's applicants and location, and each person's figures. Absent on links shared before it.
 */
export type SimpleView = {
  /** "Shortlist for Falcon Pay": the agency client the job is for, or null in-house. */
  client: string | null;
  answerBy: string | null;
  /** The recruiter by display name, never an address. */
  recruiter: string;
  applicants: number;
  location: string | null;
  members: ShortlistMember[];
};

/**
 * The view's Simple part, per person in the order given. Built from named fields only, so nothing else a row carries
 * (its stage, a file name) can reach the client (AGENTS.md 1.9).
 */
export const simpleViewOf = (input: Omit<SimpleView, 'members'>, members: readonly ShortlistMember[]): SimpleView => ({
  ...input,
  members: members.map(({ candidateId, name, match, verified, atLevel: level, strengths: top, gap: short }) => ({
    candidateId,
    name,
    match,
    verified,
    atLevel: level,
    strengths: top,
    gap: short,
  })),
});

/** "Send to Huda": the ticked people, 1 to 10 recipients, the answer-by day, the reminder and the note. */
export const sendShortlistSchema = z.strictObject({
  jobId: z.uuid(),
  candidateIds: z.array(z.uuid()).min(1).max(50),
  recipients: z
    .array(recipientSchema)
    .min(1)
    .max(RECIPIENTS_MAX)
    .refine((rows) => !hasDuplicateEmail(rows.map((r) => r.email)), 'duplicate_email'),
  answerBy: z.iso.date(),
  remind: z.boolean(),
  note: z.string().trim().max(NOTE_MAX),
});
export type SendShortlistInput = z.input<typeof sendShortlistSchema>;

/** `sent`: the emails wait out "Undo send". `linked`: sending is off here, so each link is returned once to copy. */
export type SendResult =
  | { status: 'sent' }
  | { status: 'linked'; links: { client: string; url: string }[] }
  | { status: 'error'; error: 'invalid' | 'rawData' | 'failed' };

/** The latest send on the job, as "Sent" tracks it. */
export type SentShortlist = {
  packId: string;
  /** The first recipient's name: "We will tell you the moment Huda answers". */
  client: string;
  sharedAt: Date;
  /** Sent today in the workspace's time zone: "Today 11:20". */
  today: boolean;
  /** Whether "Undo send" still applies (every link live and within the window); else "Revoke link". */
  undoUntil: Date | null;
  /** The first link opened, or null ("Not yet"). */
  openedAt: Date | null;
  /** People the client chose for, of the pack's. */
  decided: number;
  of: number;
  /** The pack's people with a scheduled interview on this job. */
  interviews: number;
  /** Each live link, to revoke. */
  links: { shareId: string; client: string }[];
};

/** The send page as the server hands it to the browser (AIV-P1-268). */
export type SendPage = {
  jobId: string;
  job: string;
  /** "Send the shortlist to Falcon Pay": the agency client, or null in-house. */
  client: string | null;
  /** The job's location and how many people applied, as the client's page names them. */
  location: string | null;
  applicants: number;
  rows: ShortlistRow[];
  /** The job's hiring owner, offered as the recipient; null when the job has none. */
  recipient: { name: string; email: string } | null;
  answerBy: string[];
  /** Whether email leaves here (OUTBOUND); off, the links are shown once to copy and no reminder is offered. */
  outbound: boolean;
  /** For the preview: the workspace's name and the recruiter's. */
  workspace: string;
  sender: string;
  sent: SentShortlist | null;
  earlier: PackLink[];
};

/** "Send the shortlist" as the page draws it; the controller below builds it. */
export type SendView = {
  /** True after a send (or with one on the page) until "Send another shortlist". */
  showSent: boolean;
  onAnother: () => void;
  ticked: ReadonlySet<string>;
  onTick: (candidateId: string, on: boolean) => void;
  /** Maybe and Needs more evidence are listed too: lower-ranked people stay reachable (AGENTS.md 1.5). */
  everyone: boolean;
  onEveryone: () => void;
  /** `owner`: the job's hiring owner, offered first and drawn as a card. */
  recipients: { key: number; name: string; email: string; owner: boolean }[];
  onRecipientChange: (index: number, field: 'name' | 'email', value: string) => void;
  onAdd: (() => void) | null;
  onRemove: (index: number) => void;
  errors: { name?: true; email?: 'invalid' | 'duplicate' }[];
  answerBy: string;
  onAnswerBy: (day: string) => void;
  remind: boolean;
  onRemind: (on: boolean) => void;
  note: string;
  onNote: (note: string) => void;
  noteTooLong: boolean;
  previewing: boolean;
  onPreview: (open: boolean) => void;
  /** Disabled until someone is ticked. */
  canSend: boolean;
  pending: boolean;
  error: 'failed' | 'rawData' | 'invalid' | null;
  onSend: () => void;
  linked: { client: string; url: string }[] | null;
  /** "Undo send" while its window lasts. */
  undoOpen: boolean;
  undoing: boolean;
  undo: 'undone' | 'expired' | 'failed' | null;
  onUndo: () => void;
  revoking: string | null;
  revokeFailed: boolean;
  onRevoke: (shareId: string) => void;
};
