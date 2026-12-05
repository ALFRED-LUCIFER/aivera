import {
  DECISIONS,
  memberFactsSchema,
  NOTE_MAX,
  packNoteSchema,
  type CitedStatement,
  type DecisionValue,
  type MemberFacts,
  type MemberSummary,
  CLIENT_CHOICES,
  CLIENT_NAME_MAX,
  FEEDBACK_MAX,
  JOIN_TIMES_MAX,
  type TimeRange,
  hasDuplicateEmail,
  RECIPIENTS_MAX,
  type ClientChoice,
  type ShareSummary,
} from '@credalent/decisions';
import { z } from 'zod';
import type { Accent } from '@/features/branding/domain/branding.ts';
import type { NeedRow } from '@/features/evidence-profile/domain/needs.ts';
import type { QuestionsView } from '@/features/evidence-profile/domain/questions.ts';
import type { OverviewCompetency } from './overview.ts';
import type { JoinDraft } from './client.ts';
import type { SimpleView } from './send.ts';

export { DECISIONS, NOTE_MAX, type DecisionValue };

/**
 * A member's card text (AIV-P2-011), written by the worker when they joined: `preparing` until it is, `ready` with the
 * cited strengths, risks, Round 1 finding and Credalent's recommendation, or `unavailable` (no answer with valid
 * citations) with the assessment's own competencies that meet the job's need and those short of it, from the
 * assessment the member joined with (empty once a newer one or another rubric version replaced it).
 */
export type CardSummary =
  | { status: 'preparing' }
  | { status: 'ready'; summary: MemberSummary }
  | { status: 'unavailable'; strengths: NeedRow[]; risks: NeedRow[] };

/** A decision pack page as the server hands it to the browser (AIV-P2-010): plain data, scores as snapshotted. */
export type PackPage = {
  jobId: string;
  packId: string;
  name: string;
  job: string;
  /** The agency client the job is for ("Prepared for Falcon Pay"); null in-house, and for a reader who may not list clients. */
  client: string | null;
  preparedAt: Date;
  /** The approved rubric version the pack is on, or null once the job's approved version has moved on. */
  rubricVersion: number | null;
  /** "What the role needs" and "Competencies and weights" from the pack's rubric version; null once it has moved on. */
  role: { successStatement: string; competencies: { name: string; weightPercent: number }[] } | null;
  /** In reading order: highest backed score first (`byBackedScore`). */
  members: {
    candidateId: string;
    name: string | null;
    backedScore: number;
    upperBound: number;
    /** Who added the member and when; null on members added before this was stored, or once that account is gone. */
    added: { by: string; at: Date } | null;
    summary: CardSummary;
    /** The recorded decision (AIV-P2-012), or null while none is recorded. */
    decision: DecisionValue | null;
    /** What the recruiter knows about the member and Credalent has not checked (AIV-P1-174), or null when none. */
    facts: MemberFacts | null;
  }[];
  /** The recruiter's note for the hiring owner (AIV-P1-174), or null. */
  note: string | null;
  /** Whether the reader may write the note and the facts: admins and recruiters (`pack.prepare`). */
  mayPrepare: boolean;
  /** The job's other applicants: they stay in the ranking and can be added to a later pack. */
  others: number;
  /** Whether the reader may record the decisions and the hire: a recruiter or an admin (AIV-P1-217). */
  mayDecide: boolean;
  /** Who recorded the decisions and when; null while undecided. `by` is null once that account is gone. */
  decided: { by: string | null; at: Date } | null;
  /** The hires recorded on the pack's members (AIV-P2-032): who recorded each and when. */
  hires: { candidateId: string; by: string | null; at: Date }[];
};

/**
 * The pack as the hiring owner will see it (AIV-P1-116): summaries and sources only, never a contact detail, a CV or an
 * evidence file (AGENTS.md 1.9). `workspace` is the workspace's name, for the branded header.
 */
export type PackPreview = Pick<PackPage, 'name' | 'job' | 'preparedAt' | 'note' | 'decided'> & {
  workspace: string;
  /** "Prepared for": an agency job's client, an in-house job's hiring owner as named on the job, or null (AIV-P1-175). */
  preparedFor: string | null;
  /** The pack's rubric competencies, heaviest first; null once the job's approved version has moved on. */
  competencies: OverviewCompetency[] | null;
  /** The job's CVs read and candidates assessed on its approved version, read when the page loads (`asOf`). */
  counts: { cvsRead: number; assessed: number; asOf: Date };
  members: (Pick<
    PackPage['members'][number],
    'candidateId' | 'name' | 'backedScore' | 'upperBound' | 'summary' | 'facts' | 'decision'
  > & {
    /** The levels of the assessment the member joined with; null once a newer one replaced it ("Not yet available"). */
    levels: NeedRow[] | null;
    /** "Questions worth asking" (AIV-P1-176): the stored suggestions for the member's latest snapshot. */
    questions: PackQuestions;
  })[];
};

/** A suggested question as a card shows it: its text and the sources it cites (null: the job's scoring guide). */
export type PackQuestion = { text: string; sources: (string | null)[] };

/** "Questions worth asking": up to `QUESTIONS_SHOWN`, or why there are none. */
export type PackQuestions =
  { status: 'not_suggested' | 'no_gaps' | 'stale' } | { status: 'suggested'; questions: PackQuestion[] };

export const QUESTIONS_SHOWN = 3;

/**
 * The card's questions from the stored set (null: no snapshot on the approved version, so none asked for yet). Stale
 * questions are not shown: they were written for evidence that has changed. Only the text and each source's name leave
 * the server; the cited quotes, and the strong and weak answers, stay on the profile.
 */
export function packQuestions(view: QuestionsView | null): PackQuestions {
  if (!view || view.status === 'not_suggested') return { status: 'not_suggested' };
  if (view.status === 'no_gaps') return { status: 'no_gaps' };
  if (view.stale) return { status: 'stale' };
  const questions = view.gaps
    .flatMap((g) => g.questions)
    // A question whose every cited item is no longer listed names no source: it is left out.
    .filter((q) => q.citations.length > 0)
    .slice(0, QUESTIONS_SHOWN)
    .map((q) => ({ text: q.text, sources: [...new Set(q.citations.map((c) => c.label))] }));
  return questions.length > 0 ? { status: 'suggested', questions } : { status: 'not_suggested' };
}

/** The shared link's dates (AIV-P2-013); only `/share/[token]` passes them. */
export type ShareDates = { sharedAt: Date; expiresAt: Date };

/** "Backed by evidence" and "Still to test in the interview": a competency proven at the level the job needs, or not. */
export const byNeed = (rows: readonly NeedRow[]) => ({
  strengths: rows.filter((r) => r.proven >= r.needed),
  risks: rows.filter((r) => r.proven < r.needed),
});

/**
 * The pack's reading order (AIV-P1-165): highest backed score first. A tie keeps the order the members joined in: the
 * claim range never breaks it, since a claim counts zero (AGENTS.md 1.6).
 */
export const byBackedScore = <T extends { backedScore: number }>(members: readonly T[]): T[] =>
  members.toSorted((a, b) => b.backedScore - a.backedScore);

/** What separates a member from the one listed above them, in one line: the gap in backed score, or none. */
export type Standing =
  { key: 'first' } | { key: 'level'; name: string } | { key: 'below'; name: string; points: number };

/** `members` in `byBackedScore` order; `name` is the member above, as the page shows it. */
export function standing(members: readonly { backedScore: number }[], index: number, nameAbove: string): Standing {
  const [above, member] = [members[index - 1], members[index]];
  if (!above || !member) return { key: 'first' };
  const points = above.backedScore - member.backedScore;
  return points === 0 ? { key: 'level', name: nameAbove } : { key: 'below', name: nameAbove, points };
}

type Citation = CitedStatement['citations'][number];

/**
 * The distinct sources a card section cites, in the order first cited: a statement's "[2]" is the second one. The
 * assessment's own facts (`itemId` null) are one source.
 */
export function numberedSources(citations: readonly Citation[]): Citation[] {
  const sources = new Map<string | null, Citation>();
  for (const c of citations) if (!sources.has(c.itemId)) sources.set(c.itemId, c);
  return [...sources.values()];
}

/** The pack page's states: loading.tsx and error.tsx render the first two. */
export type DecisionPackView =
  { status: 'loading' } | { status: 'error'; onRetry: () => void } | { status: 'ready'; pack: PackPage };

/** One undecided pack on the job's Decision tab. */
export type PackLink = { id: string; name: string; members: number };

/** Why one candidate's decision was made: required, and written to that candidate's audit entry (AIV-P1-272). */
export const decisionReasonSchema = z.string().trim().min(1).max(NOTE_MAX);

/**
 * The recruiter's confirmed decisions (AIV-P2-012): one per member, each with its own reason (AIV-P1-272), written to
 * that decision's audit entry. Strict, so the earlier shape with one top-level `reason` is refused. The server action
 * validates it with this schema; the decisions module checks it again.
 */
export const recordDecisionsSchema = z.strictObject({
  packId: z.uuid(),
  decisions: z
    .array(z.strictObject({ candidateId: z.uuid(), decision: z.enum(DECISIONS), reason: decisionReasonSchema }))
    .min(1)
    .max(50),
});

/** "Copy to each reason": the starting reason into every member's reason that is still empty; a written one stays. */
export const copyToEmptyReasons = (
  reasons: Readonly<Record<string, string>>,
  candidateIds: readonly string[],
  starting: string,
): Record<string, string> =>
  Object.fromEntries(candidateIds.map((id) => [id, reasons[id]?.trim() ? reasons[id] : starting]));

/** The members whose reason is missing or too long, in pack order: "Give a reason for Arjun Menon". */
export const unreasoned = (
  members: readonly Pick<PackPage['members'][number], 'candidateId'>[],
  reasons: Readonly<Record<string, string>>,
) => members.map((m) => m.candidateId).filter((id) => !decisionReasonSchema.safeParse(reasons[id] ?? '').success);

export type RecordDecisionsResult =
  { ok: true; decidedAt: Date } | { ok: false; error: 'invalid' | 'decided' | 'failed' };

/** "Record hire" on a member advanced on the decided pack (AIV-P2-032), with the reason audited. */
export const recordHireSchema = z.strictObject({
  packId: z.uuid(),
  candidateId: z.uuid(),
  reason: z.string().trim().min(1).max(NOTE_MAX),
});

export type RecordHireResult = { ok: true } | { ok: false; error: 'invalid' | 'recorded' | 'failed' };

/** What "Record the hire" shows and does; its controller hook builds it. */
export type HireView = {
  /** The member whose hire is being previewed, or null. */
  choosing: string | null;
  onOpen: (candidateId: string) => void;
  onCancel: () => void;
  reason: string;
  onReasonChange: (reason: string) => void;
  onReasonBlur: () => void;
  reasonError: boolean;
  error: 'recorded' | 'failed' | null;
  /** Rejects when nothing was recorded; false, and nothing sent, when the reason is empty. */
  onConfirm: () => Promise<boolean>;
};

/** The members with no decision chosen, in pack order: "Choose a decision for Huda Al Mansoori". */
export const undecided = (
  members: readonly Pick<PackPage['members'][number], 'candidateId'>[],
  choices: Readonly<Record<string, DecisionValue>>,
) => members.filter((m) => !choices[m.candidateId]).map((m) => m.candidateId);

/** The decision an owner's answer starts from (AIV-P1-282): a Question starts none. */
const FROM_OWNER: Partial<Record<ClientChoice, DecisionValue>> = {
  interview: 'advance',
  hold: 'hold',
  pass: 'do_not_advance',
};

/**
 * Each candidate's answer on the newest link the client answered (links come newest first), and the decision it starts
 * "Record decisions" from (AIV-P1-282). A starting point only: the recruiter changes it, gives each reason and confirms.
 */
export type ShareSummaryLike = Pick<ShareSummary, 'respondedAt' | 'responses'>;
export function ownerAnswers(links: readonly ShareSummaryLike[]) {
  const said: Record<string, ClientChoice> = {};
  for (const link of links.filter((l) => l.respondedAt))
    for (const r of link.responses) said[r.candidateId] ??= r.choice;
  const choices = Object.fromEntries(
    Object.entries(said).flatMap(([id, choice]) => {
      const decision = FROM_OWNER[choice];
      return decision ? [[id, decision]] : [];
    }),
  ) as Record<string, DecisionValue>;
  return { said, choices };
}

/** What "Record the decision" shows and does; the controller hook builds it and the components only render it. */
export type RecordView = {
  /**
   * The decision chosen per candidate id: at first the hiring owner's answer where there is one (AIV-P1-282), otherwise
   * none (the recommendation decides nothing).
   */
  choices: Readonly<Record<string, DecisionValue>>;
  /** The hiring owner's answer per candidate id, marked "Hiring owner chose" beside the decision (AIV-P1-282). */
  ownerChose: Readonly<Record<string, ClientChoice>>;
  onChoose: (candidateId: string, decision: DecisionValue) => void;
  /** Members with no decision, once "Record decisions" was chosen. */
  missing: readonly string[];
  onRecord: () => void;
  /** True while the preview is open. */
  previewing: boolean;
  /** Each member's own reason by candidate id (AIV-P1-272). */
  reasons: Readonly<Record<string, string>>;
  onReasonChange: (candidateId: string, reason: string) => void;
  /** The optional starting reason, copied nowhere until "Copy to each reason" is chosen. */
  starting: string;
  onStartingChange: (reason: string) => void;
  onCopy: () => void;
  /** Members with no reason, once the person confirmed with one missing: "Give a reason for {name}". */
  unreasoned: readonly string[];
  /** The member whose reason takes the focus after such a confirm: the first one missing. */
  focusReason: string | null;
  error: 'decided' | 'failed' | null;
  /** When this person recorded the decisions on this page; from then on the choices are read-only. */
  recordedAt: Date | null;
  /** Rejects when nothing was recorded; false, and nothing sent, when a reason is missing. */
  onConfirm: () => Promise<boolean>;
  onCancel: () => void;
};

// AIV-P1-174: the recruiter's note for the hiring owner and what they know about each member. The server actions
// validate with these schemas and the decisions module checks them again (AGENTS.md 3.7).
export const packNoteInputSchema = z.strictObject({ packId: z.uuid(), note: packNoteSchema });
export const memberFactsInputSchema = z.strictObject({
  packId: z.uuid(),
  candidateId: z.uuid(),
  facts: memberFactsSchema,
});

/**
 * A refused save names the field and its message's i18n key (`decisionPack.facts.salary.range`), never the value; 'failed'
 * is anything else: nothing was saved.
 */
export type SaveResult =
  { ok: true } | { ok: false; error: 'invalid'; field: string; message: string } | { ok: false; error: 'failed' };

/** The first refusal of a zod parse as the field and message key, or null when it passed. */
export function refusal(result: z.ZodSafeParseResult<unknown>): { field: string; message: string } | null {
  const issue = result.error?.issues[0];
  return issue ? { field: issue.path.join('.'), message: issue.message } : null;
}

/** Each refused field of the facts, by its name (`salary`), with its message key. */
export const factErrors = (facts: unknown): Record<string, string> =>
  Object.fromEntries(
    (memberFactsSchema.safeParse(facts).error?.issues ?? []).map((i) => [String(i.path[0]), i.message] as const),
  );

/** The facts dialog's fields as typed: amounts in major units ("35000"), languages separated by commas. */
export type FactsForm = {
  notice: string;
  salaryMin: string;
  salaryMax: string;
  currency: 'AED' | 'SAR';
  location: string;
  languages: string;
  availability: string;
};

/** The stored facts as the dialog shows them, empty where not given. */
export const factsForm = (facts: MemberFacts | null): FactsForm => ({
  notice: facts?.notice?.toString() ?? '',
  salaryMin: facts?.salary ? String(facts.salary.minMinor / 100) : '',
  salaryMax: facts?.salary ? String(facts.salary.maxMinor / 100) : '',
  currency: facts?.salary?.currency ?? 'AED',
  location: facts?.location ?? '',
  languages: facts?.languages.join(', ') ?? '',
  availability: facts?.availability ?? '',
});

const number = (typed: string) => (typed.trim() === '' ? null : Number(typed));
// Major to minor units; more than two decimals stays fractional, so the schema refuses it (AGENTS.md 3.8).
const minor = (typed: string) => (typed.trim() === '' ? null : Number((Number(typed) * 100).toFixed(6)));

/** What the dialog sends: both amounts empty is no salary expectation; one alone is refused by the schema. */
export const factsOf = (form: FactsForm) => ({
  notice: number(form.notice),
  salary:
    form.salaryMin.trim() === '' && form.salaryMax.trim() === ''
      ? null
      : { minMinor: minor(form.salaryMin), maxMinor: minor(form.salaryMax), currency: form.currency },
  location: form.location,
  languages: form.languages
    .split(',')
    .map((l) => l.trim())
    .filter(Boolean),
  availability: form.availability,
});

/** "Note for the hiring owner"; its controller hook builds it. */
export type NoteView = {
  note: string;
  onNoteChange: (note: string) => void;
  onSave: () => void;
  pending: boolean;
  /** The refused limit's message key, or 'failed' when the save did not go through; what was typed stays. */
  error: string | null;
  saved: boolean;
};

/** "Add what you know" / "Edit what you know" on each member; one controller for the pack's dialogs. */
export type FactsView = {
  /** The member whose dialog is open, or null. */
  openFor: string | null;
  onOpenChange: (candidateId: string, open: boolean) => void;
  form: FactsForm;
  onFieldChange: <K extends keyof FactsForm>(field: K, value: FactsForm[K]) => void;
  /** Per field (`notice`, `salary`, `languages`, `location`, `availability`), the refused limit's message key. */
  errors: Readonly<Record<string, string>>;
  /** The save did not go through: the dialog stays open with what was typed. */
  failed: boolean;
  pending: boolean;
  onSave: () => void;
};

/** The client shortlist page for a link's token (AIV-P2-013): the token is the only thing in the path. */
export const sharePath = (token: string) => `/share/${token}`;

/**
 * What the client page shows, stored with the link when it is shared (AIV-P2-013): the preview the recruiter saw,
 * prepared for the client by the name the recruiter gave, and the workspace's accent. The logo stays out: it is served
 * to signed-in members only. Summaries and sources only, by construction (`PackPreview`), and the decisions module
 * refuses any view carrying a file link or contact detail.
 */
export type ClientView = PackPreview & {
  accent: Accent;
  /** Simple mode's part (AIV-P1-268): the answer-by day and each person's figures; absent on links shared before it. */
  simple?: SimpleView;
};

export const clientViewOf = (preview: PackPreview, clientName: string, accent: Accent): ClientView => ({
  ...preview,
  preparedFor: clientName,
  accent,
});

/** The stored view as the page reads it: our own write at share time, so only its dates need reviving from JSON. */
export function clientViewFrom(stored: Record<string, unknown>): ClientView {
  const view = stored as unknown as ClientView;
  return {
    ...view,
    preparedAt: new Date(view.preparedAt),
    counts: { ...view.counts, asOf: new Date(view.counts.asOf) },
    // Links shared before AIV-P1-218 stored no decisions.
    decided: view.decided ? { ...view.decided, at: new Date(view.decided.at) } : null,
    members: view.members.map((m) => ({ ...m, decision: m.decision ?? null })),
  };
}

/** "Share with client": who it goes to; the view is built on the server from the pack, never sent by the browser. */
export const recipientSchema = z.strictObject({
  name: z.string().trim().min(1).max(CLIENT_NAME_MAX),
  email: z.email().max(254),
});

/** 1 to 10 people (AIV-P1-218), each a valid address, none twice: one bad row sends nothing. */
export const shareInputSchema = z.strictObject({
  jobId: z.uuid(),
  packId: z.uuid(),
  recipients: z
    .array(recipientSchema)
    .min(1)
    .max(RECIPIENTS_MAX)
    .refine((rows) => !hasDuplicateEmail(rows.map((r) => r.email)), 'duplicate_email'),
});

export { RECIPIENTS_MAX };

/** `sent`: the emails are queued. `linked`: sending is off here, so each link is returned once for the person to send. */
export type ShareResult =
  | { status: 'sent' }
  | { status: 'linked'; links: { client: string; url: string }[] }
  | { status: 'error'; error: 'invalid' | 'rawData' | 'failed' };

/** The pack's client links and what "Share with client" needs; null for a reader who may not share. */
export type ClientLinks = {
  links: ShareSummary[];
  /** The workspace's `clientShareLinkDays` setting now, and when a link made now would expire. */
  days: number;
  expiresAt: Date;
  /** Whether email leaves here (OUTBOUND); off, the link is shown once to copy. */
  outbound: boolean;
  /** The member sharing and their workspace, as the email names them. */
  sender: string;
  workspace: string;
  /** The job's hiring owner, offered as the first recipient (AIV-P1-218); null when the job has none. */
  hiringOwner: { name: string; email: string } | null;
};

/** "Share with client" and "Revoke link" as the pack page draws them. */
export type ShareView = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Who gets a link, 1 to 10 rows; `owner` marks the job's hiring owner, offered first (AIV-P1-218). */
  recipients: { key: number; name: string; email: string; owner: boolean }[];
  onRecipientChange: (index: number, field: 'name' | 'email', value: string) => void;
  /** "Add another person", while fewer than 10. */
  onAdd: (() => void) | null;
  onRemove: (index: number) => void;
  /** Field errors per row once a confirm was tried. */
  errors: { name?: true; email?: 'invalid' | 'duplicate' }[];
  /** The pack carries a contact detail or a file link in a quote, so it cannot be shared. */
  rawData: boolean;
  /** Resolves false with a field error; rejects when nothing was sent. */
  onConfirm: () => Promise<boolean>;
  /** The links to copy once, one per person, when sending is off here. */
  linked: { url: string; client: string }[] | null;
  onDismissLinked: () => void;
  revoking: string | null;
  revokeFailed: boolean;
  onRevoke: (shareId: string) => void;
};

/** "Send decisions to the recruiter": a choice for every candidate, each with optional feedback. */
export const clientDecisionsSchema = z.strictObject({
  token: z.string().min(1).max(64),
  responses: z
    .array(
      z.strictObject({
        candidateId: z.uuid(),
        choice: z.enum(CLIENT_CHOICES),
        feedback: z.string().trim().max(FEEDBACK_MAX).optional(),
        // "I'll join the interview" and when (AIV-P1-282); the decisions module checks them again.
        willJoin: z.boolean().optional(),
        times: z
          .array(z.strictObject({ start: z.iso.datetime(), end: z.iso.datetime() }))
          .max(JOIN_TIMES_MAX)
          .optional(),
      }),
    )
    .max(50),
});

/** What sending did, as the page shows it. */
export type ClientDecisionsResult =
  | { status: 'sent'; respondedAt: Date }
  | { status: 'incomplete'; missing: string[] }
  | { status: 'already_sent' | 'decided' | 'gone' | 'limited' | 'failed' };

/** The client's choices as the shortlist draws them; read-only once sent. */
export type ClientChoicesView = {
  choices: Record<string, ClientChoice | undefined>;
  feedback: Record<string, string>;
  onChoose: (candidateId: string, choice: ClientChoice) => void;
  onFeedback: (candidateId: string, text: string) => void;
  /** "I'll join the interview" and the times that suit, per candidate chosen Interview (AIV-P1-282). */
  joins: Record<string, JoinDraft>;
  onJoin: (candidateId: string, join: JoinDraft) => void;
  /** The times sent, as UTC ranges, once the answers are sent. */
  sentJoins: Record<string, { willJoin: boolean; times: TimeRange[] }>;
  /** Candidates a send found with no choice. */
  missing: string[];
  /** Candidates chosen "Question" with no question written yet (AIV-P1-269). */
  needsText: string[];
  /** "N of M decided": chosen, and a Question with its text. */
  decided: number;
  /** When the client sent them; null until then. */
  sentAt: Date | null;
  pending: boolean;
  error: 'already_sent' | 'decided' | 'gone' | 'limited' | 'failed' | null;
  onSend: () => void;
};
