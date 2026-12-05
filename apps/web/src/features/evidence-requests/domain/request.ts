import type { FollowUpPolicy } from '@credalent/evidence';
import { z } from 'zod';

// AIV-P1-038: an evidence request's message, drafted for one person and one role and shown as a preview. Pure.

export const openInput = z.object({ candidateId: z.uuid(), jobId: z.uuid() });

export const MESSAGE_MAX = 5000;
export const saveInput = z.object({ requestId: z.uuid(), message: z.string().trim().min(1).max(MESSAGE_MAX) });

/** One candidate's draft as the server hands it to the browser. */
export type DraftPreview = {
  requestId: string;
  /** A message already saved on the draft (a person's edit): shown as it is. */
  saved: string | null;
  /** The open claims the request names, in the request's order. */
  claims: string[];
  /** The model's phrase for each claim and its examples; null when the template stands in. */
  drafted: { phrases: string[]; examples: string[] } | null;
  /**
   * The request asks for a public repository because the CV lists a GitHub profile Credalent could not read: its own
   * item (AIV-P1-210), listed after the claims, which the person may leave out unless it is the only one.
   */
  listedProfile: boolean;
  /** The request asks the candidate to confirm the GitHub login her CV lists (AIV-P1-187), last; it cannot be left out. */
  confirmLogin: boolean;
  /** No email on file for the candidate (AIV-P1-286): one request goes by a copied link. */
  noEmail?: boolean;
};

export type OpenOutcome =
  | { status: 'ready'; draft: DraftPreview }
  /** A request the person sent by a copied link, still waiting for the candidate (AIV-P1-204). */
  | { status: 'linkSent'; requestId: string }
  | { status: 'nothing' | 'alreadySent' | 'failed' };
export type SaveOutcome = { ok: boolean };

/** "Send request" or "Send N requests" (AIV-P1-039): each draft with the message the person confirmed. */
export const sendInput = z.object({
  requests: z
    .array(
      z.object({
        requestId: z.uuid(),
        message: z.string().trim().min(1).max(MESSAGE_MAX),
        /** The person left the listed-profile item out (AIV-P1-210). */
        withoutListedProfile: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(50),
  followUp: z.boolean(),
});
export type SendInput = z.infer<typeof sendInput>;
/**
 * The candidate's upload-page link, shown once (AIV-P1-204): `path` is `portalPath(token)`, the opaque token only, and
 * `message` the one the person confirmed, for them to send it themselves.
 */
export type Linked = {
  status: 'linked';
  path: string;
  message: string;
  /** Why it went by link (AIV-P1-286): sending is off here, or the candidate has no email on file; none on a new link. */
  reason?: LinkReason;
};
export type LinkReason = 'off' | 'noEmail';
/**
 * Sent, all of them; or, with sending off, one request created and its link to copy; or none, with why: one was sent
 * already, still the unedited template, or has no email.
 */
export type SendOutcome =
  { status: 'sent'; count: number } | Linked | { status: 'alreadySent' | 'unedited' | 'noEmail' | 'failed' };

/** "Make a new link" for a request sent by a copied link (AIV-P1-204). */
export const reissueInput = z.object({ requestId: z.uuid() });
export type ReissueOutcome = Linked | { status: 'failed' };
/** "Send again" for a request whose email was not delivered (AIV-P1-170); `alreadySent`: nothing was undelivered. */
export type ResendOutcome = { status: 'sent' | 'alreadySent' | 'noEmail' | 'failed' };

/** One person's message in the preview. */
export type PreviewPerson = {
  requestId: string;
  name: string | null;
  message: string;
  /** Who wrote the message shown: the model, the template (the model did not), or a person's saved edit. */
  source: 'model' | 'template' | 'saved';
  /** How many competencies the request covers: one open claim each. */
  competencies: number;
  /** The open claims the request names, as recorded, in its order. */
  claims: string[];
  /** The listed-profile item (AIV-P1-210): null when the request has none, false when the person left it out. */
  listedProfile: boolean | null;
  /** The request asks the candidate to confirm her GitHub login (AIV-P1-187). */
  confirmLogin: boolean;
  /** The template's ask, quoting the claims as recorded, unless the model drafted the message; null then. */
  templateAsk: string | null;
};

export type SkippedOutcome = Exclude<OpenOutcome['status'], 'ready'>;

/** The preview's view model: one person from a profile, or several from a bulk selection. */
export type RequestPreviewView = {
  /** The job the request is for: "See what Sara will see" opens its preview of the upload page. */
  jobId: string;
  /** `linkSent`: a copied-link request waiting; `reissue`: its "Make a new link" preview; `linked`: the link shown once. */
  status:
    'idle' | 'drafting' | 'ready' | 'nothing' | 'alreadySent' | 'failed' | 'sent' | 'linkSent' | 'reissue' | 'linked';
  people: PreviewPerson[];
  /** Selected people the bulk preview leaves out, and why: "Not included: Arjun Menon (asked already)". */
  skipped: { name: string | null; outcome: SkippedOutcome }[];
  /** Whether sending is switched on here (OUTBOUND, AIV-P1-165); off, the person creates the request and copies its link. */
  canSend: boolean;
  /** The link and message to copy, shown once after "Create request and copy link" or "Make a new link"; else null. */
  link: { url: string; message: string; reason?: LinkReason } | null;
  /** What was copied last, for its "Copied" line; null before a copy. */
  copied: 'link' | 'message' | 'failed' | null;
  /** "Follow up automatically" on the workspace's policy (`policy`): on unless the person unticks it. */
  followUp: boolean;
  /** The workspace's follow-up policy, which the send stores (AIV-P1-107): the preview's reminder line states it. */
  policy: FollowUpPolicy;
  /** Why nothing was sent on the last try; null before one. */
  sendError: Exclude<SendOutcome['status'], 'sent' | 'linked'> | null;
  /** Whether the last edit was saved on its draft; null before any. */
  saved: boolean | null;
  /** Bumped on each opening, so the card starts fresh. */
  opened: number;
  onMessageChange: (requestId: string, message: string) => void;
  /** Saves an edited message on its draft. */
  onMessageBlur: (requestId: string) => void;
  onFollowUpChange: (followUp: boolean) => void;
  /** Keeps or leaves out a request's listed-profile item. */
  onListedProfileChange: (requestId: string, included: boolean) => void;
  /** Sends every draft shown; rejects when nothing was sent, so the preview says so. */
  onSend: () => Promise<void>;
  /** Opens the "Make a new link" preview. */
  onReissuePreview: () => void;
  /** Replaces the link; rejects when nothing changed, so the preview says so. */
  onReissue: () => Promise<void>;
  onCopy: (what: 'link' | 'message') => Promise<void>;
  onCancel: () => void;
};

/** The `evidenceRequests.message` strings, as the hook's translator gives them. */
export type MessageKey =
  | 'greeting'
  | 'greetingUnnamed'
  | 'ask'
  | 'askTemplate'
  | 'askListedProfile'
  | 'askLogin'
  | 'numbered'
  | 'quoted'
  | 'close';
export type MessageText = (key: MessageKey, values?: Record<string, string | number>) => string;

/** "See what Sara will see": the upload page as the candidate will see it, in preview mode (AIV-P1-041). */
export const previewPath = (jobId: string, requestId: string) =>
  `/app/jobs/${jobId}/requests/${requestId}/preview` as const;

/** The person and role the message is for: only these, and the draft's own parts, reach it. */
export type Addressee = { name: string | null; jobTitle: string };

/**
 * The template's ask: the claims quoted as they were recorded, which is recruiter wording and may come from interview
 * notes. A message that still holds it is the unedited template, and is never sent (AIV-P1-039). Null with no claims
 * (a request for the listed profile only, AIV-P1-210): nothing is quoted.
 */
export const templateAsk = (t: MessageText, jobTitle: string, claims: string[]) =>
  claims.length === 0
    ? null
    : [
        t('askTemplate', { jobTitle, count: claims.length }),
        ...claims.map((text, i) => t('numbered', { n: i + 1, text: t('quoted', { text }) })),
      ].join('\n');

/**
 * True while a message still holds the template's ask as it stands: a person must rewrite it before sending. Edited
 * means a change inside the ask (its sentence or a quoted claim); a new greeting or close alone is not an edit.
 */
export const sendsTemplateUnedited = (message: string, ask: string | null) => ask !== null && message.includes(ask);

// shortcut: the first word of the display name is taken as the first name ("Sara Al Qahtani" → "Sara"); store a
// preferred first name on the candidate if a pilot name reads wrong.
export const firstNameOf = (name: string | null) => name?.trim().split(/\s+/)[0] || null;

/**
 * The message the preview shows first: the saved one, or the house template around the model's phrases. With no
 * phrases (the template), each claim is quoted as it was recorded; with no claims it asks for a public repository (the
 * listed profile is the only item, AIV-P1-210). `list` joins words as the locale does.
 */
export function composeMessage(
  t: MessageText,
  list: (items: string[], type: 'conjunction' | 'disjunction') => string,
  { name, jobTitle }: Addressee,
  draft: DraftPreview,
): string {
  if (draft.saved !== null) return draft.saved;
  const firstName = firstNameOf(name);
  const greeting = firstName ? t('greeting', { firstName }) : t('greetingUnnamed');
  const numbered = (texts: string[]) => texts.map((text, i) => t('numbered', { n: i + 1, text }));
  const ask = draft.drafted
    ? t('ask', {
        jobTitle,
        asks: list(numbered(draft.drafted.phrases), 'conjunction'),
        examples: list(draft.drafted.examples, 'disjunction'),
      })
    : (templateAsk(t, jobTitle, draft.claims) ?? (draft.listedProfile ? t('askListedProfile', { jobTitle }) : null));
  // The login item's own line (AIV-P1-187): the upload page asks for it.
  const login = draft.confirmLogin ? t('askLogin') : null;
  return [greeting, ask, login, t('close')].filter((part) => part !== null).join('\n\n');
}
