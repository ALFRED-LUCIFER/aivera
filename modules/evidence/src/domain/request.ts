// Evidence requests (AIV-P1-037): one request per candidate per job, naming only that candidate's open claims, with a
// follow-up policy. A person makes every first contact (AGENTS.md 1.5): only a user can send a draft; the system may
// only record what happens after (opened, answered, gone quiet).
import { CV_ROLE_LIMIT } from './cv.ts';
import type { EvidenceItem } from './evidence.ts';

export const REQUEST_STATUSES = ['draft', 'sent', 'opened', 'answered', 'quiet', 'closed'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** How a sent request reached the candidate: Credalent's email, or a link the recruiter copied and sent (AIV-P1-204). */
export const REQUEST_CHANNELS = ['email', 'link'] as const;
export type RequestChannel = (typeof REQUEST_CHANNELS)[number];

/** How a request's email was not delivered (AIV-P1-170): refused for good by the provider, or bounced. */
export const DELIVERY_FAILURES = ['failed', 'bounced'] as const;
export type DeliveryFailure = (typeof DELIVERY_FAILURES)[number];

/** A link request still waiting for the candidate: the only kind whose link "Make a new link" may replace. */
export const REISSUABLE: readonly RequestStatus[] = ['sent', 'opened', 'quiet'];

/** Who moves a request: a signed-in user, or the system (the worker, the candidate portal). */
export type RequestActor = 'user' | 'system';

/** A follow-up policy: reminders `afterDays` apart, at most `maxCount` of them. */
export type FollowUpPolicy = { afterDays: number; maxCount: number };

/** The database refuses a higher `follow_up_max_count` (request_follow_up_check). */
const MAX_FOLLOW_UPS = 2;

/** A draft's policy until it is sent: after 2 days, at most twice. The send stores the workspace's (`followUpPolicy`). */
export const DEFAULT_FOLLOW_UP = { afterDays: 2, maxCount: 2 } as const;

/**
 * The workspace's follow-up settings (AIV-P1-051) as the policy a send stores and its preview states (AIV-P1-107).
 */
// shortcut: the setting allows up to 3 reminders but the database caps a request at MAX_FOLLOW_UPS, so 3 sends 2 (and
// the preview says twice); raise request_follow_up_check, the follow-up slot schema and this cap together if the owner
// wants 3.
export const followUpPolicy = (settings: {
  evidenceFollowUpAfterDays: number;
  evidenceFollowUpMax: number;
}): FollowUpPolicy => ({
  afterDays: settings.evidenceFollowUpAfterDays,
  maxCount: Math.min(settings.evidenceFollowUpMax, MAX_FOLLOW_UPS),
});

/** A request still waiting for the candidate: only these are reminded or flagged quiet (AIV-P1-040). */
export const WAITING: readonly RequestStatus[] = ['sent', 'opened'];

/**
 * What follow-up slot `slot` (1, 2, …) of a sent request does (AIV-P1-040): a reminder for each of its `maxCount`, then
 * the quiet flag one interval after the last, then nothing. With follow-up off (`maxCount` 0, every link request) the
 * first slot flags it quiet, so a candidate who goes quiet is shown without any email.
 */
export const followUpStep = (maxCount: number, slot: number): 'remind' | 'quiet' | null =>
  slot <= maxCount ? 'remind' : slot === maxCount + 1 ? 'quiet' : null;

/** When slot `slot` falls due: `afterDays` days apart, counted from the send. */
export const followUpDueAt = (sentAt: Date, afterDays: number, slot: number) =>
  new Date(sentAt.getTime() + slot * afterDays * 86_400_000);
export const PORTAL_TOKEN_DAYS = 30;

/** The candidate's upload page for a request (AIV-P1-041): the opaque, URL-safe portal token only (AGENTS.md 1.2). */
export const portalPath = (token: string) => `/r/${token}`;

const TRANSITIONS: Record<RequestStatus, Partial<Record<RequestStatus, RequestActor>>> = {
  // Sending is a person's decision; nothing else can make the first contact.
  draft: { sent: 'user', closed: 'user' },
  sent: { opened: 'system', answered: 'system', quiet: 'system', closed: 'user' },
  opened: { answered: 'system', quiet: 'system', closed: 'user' },
  answered: { closed: 'user' },
  quiet: { answered: 'system', closed: 'user' },
  closed: {},
};

/** True when `actor` may move a request from `from` to `to`. */
export function canMove(from: RequestStatus, to: RequestStatus, actor: RequestActor): boolean {
  return TRANSITIONS[from][to] === actor;
}

/** The provenances that mean "rests on a claim": Claim awaiting validation, To check in interview. */
const OPEN_CLAIM: readonly EvidenceItem['provenance'][] = ['claim', 'awaiting-defence'];

export type OpenClaim = { competencyId: string; itemId: string; claim: string };

/**
 * A GitHub profile the CV lists that Credalent could not read (AIV-P1-179), asked for as its own request item
 * (AIV-P1-210): "A public repository of your own work". It names no competency and is never read as evidence, so it
 * counts zero. The login is candidate personal data.
 */
export type ListedProfileItem = { expansionId: string; login: string };

/**
 * The candidate's open claims for one job: one per competency, from items that rest on a claim, oldest first. Items
 * linked to another job, or that are not claims, never appear, so a request names only this candidate's own claims.
 * A CV role line is skipped (AIV-P1-173): it names a job held, not work to show, and would take its competency's place
 * from the work claims below it. A competency only a role line rests on gets no line (its claimed range stays).
 */
// shortcut: a role line whose contradiction was resolved shows its resolution limit (repository `shownAs`), so it is
// asked for again (evidence.draftRequest@4 gives it an ask); compare the stored limit if that case shows up in the pilot.
export function openClaims(
  jobId: string,
  items: readonly (Pick<EvidenceItem, 'id' | 'excerpt' | 'provenance' | 'limit'> & {
    competencies: readonly { jobId: string; competencyId: string }[];
  })[],
): OpenClaim[] {
  const byCompetency = new Map<string, OpenClaim>();
  for (const item of items)
    if (OPEN_CLAIM.includes(item.provenance) && item.limit !== CV_ROLE_LIMIT)
      for (const link of item.competencies)
        if (link.jobId === jobId && !byCompetency.has(link.competencyId))
          byCompetency.set(link.competencyId, {
            competencyId: link.competencyId,
            itemId: item.id,
            claim: item.excerpt,
          });
  return [...byCompetency.values()];
}

/** One ask of a request: a claim sentence, once, with every competency it rests on (AIV-P1-172). */
export type ClaimGroup = { itemId: string; claim: string; competencyIds: string[] };

/**
 * A request's items grouped by claim sentence, in the request's order: a claim that maps to two competencies is asked
 * once, naming both. The request keeps one stored item per competency; only the asking is grouped.
 */
export function claimGroups(items: readonly OpenClaim[]): ClaimGroup[] {
  const groups = new Map<string, ClaimGroup>();
  for (const { competencyId, itemId, claim } of items) {
    const group = groups.get(claim);
    if (group) group.competencyIds.push(competencyId);
    else groups.set(claim, { itemId, claim, competencyIds: [competencyId] });
  }
  return [...groups.values()];
}

/**
 * The portal's answers with each one given against a group's first competency copied to the group's other
 * competencies, so every stored item of the claim carries the candidate's one answer. Other answers pass unchanged
 * (`answersFor` then refuses any that name something else, or twice).
 */
export const spreadAnswers = (items: readonly OpenClaim[], answers: readonly PortalAnswer[]): PortalAnswer[] => {
  const groups = new Map(claimGroups(items).map((g) => [g.competencyIds[0], g.competencyIds]));
  return answers.flatMap((a) =>
    (groups.get(a.competencyId) ?? [a.competencyId]).map((id) => ({ ...a, competencyId: id })),
  );
};

/**
 * A candidate's answer to one request item on the upload portal (AIV-P1-041): a link, an uploaded file, a short note on
 * how they did it (AIV-P1-286), or "I would rather walk through it in the interview". Kept against the request as a
 * draft until it is sent. The note is their own words: a claim until corroborated.
 */
export type PortalAnswer = {
  competencyId: string;
  link: string | null;
  fileId: string | null;
  interview: boolean;
  /** Trimmed, 1 to `NOTE_MAX` characters; absent or null for none. */
  note?: string | null;
};

/** The longest note a candidate may write for one item (AIV-P1-286). */
export const NOTE_MAX = 2000;

/** A portal link opens its request while it is within its days and the request still waits for an answer. */
export const portalOpen = (status: RequestStatus, expiresAt: Date, now: Date): boolean =>
  (status === 'sent' || status === 'opened' || status === 'quiet') && now.getTime() < expiresAt.getTime();

/** The answers if each names one of the request's items, at most once; null when any names something else. */
export function answersFor(
  items: readonly Pick<OpenClaim, 'competencyId'>[],
  answers: readonly PortalAnswer[],
): PortalAnswer[] | null {
  const ids = new Set(items.map((i) => i.competencyId));
  const seen = new Set<string>();
  for (const { competencyId, note } of answers) {
    if (!ids.has(competencyId) || seen.has(competencyId)) return null;
    if (note !== undefined && note !== null && (note.trim() !== note || note.length === 0 || note.length > NOTE_MAX))
      return null;
    seen.add(competencyId);
  }
  return [...answers];
}

/**
 * The portal's answers split into the claim items' and the listed-profile item's (AIV-P1-210), which the page keys by
 * its expansion id. Null when the profile item is answered twice, with a file or a note: it takes a link or the interview choice.
 */
export function splitProfileAnswer(expansionId: string | null, answers: readonly PortalAnswer[]) {
  const profile = answers.filter((a) => a.competencyId === expansionId);
  if (profile.length > 1 || profile.some((a) => a.fileId !== null || a.note)) return null;
  return { claims: answers.filter((a) => a.competencyId !== expansionId), profile: profile[0] ?? null };
}

/** Ready to send: every item has a link, a file, a note, or the interview choice (which needs none of them). */
export const answeredAll = (items: readonly Pick<OpenClaim, 'competencyId'>[], answers: readonly PortalAnswer[]) =>
  items.every((item) =>
    answers.some(
      (a) => a.competencyId === item.competencyId && (a.interview || a.link !== null || a.fileId !== null || !!a.note),
    ),
  );

/** One thing the candidate sent (AIV-P1-042): a file or a link, once, with every competency it was given for. */
export type Submission =
  | { fileId: string; link: null; competencyIds: string[] }
  | {
      fileId: null;
      link: string;
      competencyIds: string[];
    };

/**
 * A sent request's answers as what to read and what waits for the interview: each file and each link once (the portal
 * copies one answer to every competency of its claim, and a candidate may give one file for two asks), and the
 * competencies the candidate chose to walk through in the interview ("I cannot share this").
 */
export function submissionsOf(answers: readonly PortalAnswer[]): { sent: Submission[]; deferred: string[] } {
  const sent = new Map<string, Submission>();
  const add = (key: string, make: () => Submission, competencyId: string) => {
    const found = sent.get(key) ?? make();
    if (!found.competencyIds.includes(competencyId)) found.competencyIds.push(competencyId);
    sent.set(key, found);
  };
  for (const { competencyId, fileId, link } of answers) {
    if (fileId !== null) add(`file:${fileId}`, () => ({ fileId, link: null, competencyIds: [] }), competencyId);
    if (link !== null) add(`link:${link}`, () => ({ fileId: null, link, competencyIds: [] }), competencyId);
  }
  return { sent: [...sent.values()], deferred: answers.filter((a) => a.interview).map((a) => a.competencyId) };
}

/** The notes the candidate wrote (AIV-P1-286), each once with every competency it was given for. */
export function notesOf(answers: readonly PortalAnswer[]): { note: string; competencyIds: string[] }[] {
  const notes = new Map<string, string[]>();
  for (const { competencyId, note } of answers)
    if (note) notes.set(note, [...new Set([...(notes.get(note) ?? []), competencyId])]);
  return [...notes].map(([note, competencyIds]) => ({ note, competencyIds }));
}
