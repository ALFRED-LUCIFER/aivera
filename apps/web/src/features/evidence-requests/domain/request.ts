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
};

export type OpenOutcome = { status: 'ready'; draft: DraftPreview } | { status: 'nothing' | 'alreadySent' | 'failed' };
export type SaveOutcome = { ok: boolean };

/** "Send request" or "Send N requests" (AIV-P1-039): each draft with the message the person confirmed. */
export const sendInput = z.object({
  requests: z
    .array(z.object({ requestId: z.uuid(), message: z.string().trim().min(1).max(MESSAGE_MAX) }))
    .min(1)
    .max(50),
  followUp: z.boolean(),
});
export type SendInput = z.infer<typeof sendInput>;
/** Sent, all of them; or none, with why: one was sent already, still the unedited template, or has no email. */
export type SendOutcome =
  { status: 'sent'; count: number } | { status: 'alreadySent' | 'unedited' | 'noEmail' | 'failed' };

/** One person's message in the preview. */
export type PreviewPerson = {
  requestId: string;
  name: string | null;
  message: string;
  /** Who wrote the message shown: the model, the template (the model did not), or a person's saved edit. */
  source: 'model' | 'template' | 'saved';
  /** How many competencies the request covers: one open claim each. */
  competencies: number;
  /** The template's ask, quoting the claims as recorded, unless the model drafted the message; null then. */
  templateAsk: string | null;
};

/** The preview's view model: one person from a profile, or several from a bulk selection. */
export type RequestPreviewView = {
  /** The job the request is for: "See what Sara will see" opens its preview of the upload page. */
  jobId: string;
  status: 'idle' | 'drafting' | 'ready' | 'nothing' | 'alreadySent' | 'failed' | 'sent';
  people: PreviewPerson[];
  /** Whether sending is switched on here (OUTBOUND, AIV-P1-165); off, Send stays disabled. */
  canSend: boolean;
  /** "Follow up automatically after 2 days, at most twice": on unless the person unticks it. */
  followUp: boolean;
  /** Why nothing was sent on the last try; null before one. */
  sendError: Exclude<SendOutcome['status'], 'sent'> | null;
  /** Whether the last edit was saved on its draft; null before any. */
  saved: boolean | null;
  /** Bumped on each opening, so the card starts fresh. */
  opened: number;
  onMessageChange: (requestId: string, message: string) => void;
  /** Saves an edited message on its draft. */
  onMessageBlur: (requestId: string) => void;
  onFollowUpChange: (followUp: boolean) => void;
  /** Sends every draft shown; rejects when nothing was sent, so the preview says so. */
  onSend: () => Promise<void>;
  onCancel: () => void;
};

/** The `evidenceRequests.message` strings, as the hook's translator gives them. */
export type MessageKey = 'greeting' | 'greetingUnnamed' | 'ask' | 'askTemplate' | 'numbered' | 'quoted' | 'close';
export type MessageText = (key: MessageKey, values?: Record<string, string | number>) => string;

/** "See what Sara will see": the upload page as the candidate will see it, in preview mode (AIV-P1-041). */
export const previewPath = (jobId: string, requestId: string) =>
  `/app/jobs/${jobId}/requests/${requestId}/preview` as const;

/** The person and role the message is for: only these, and the draft's own parts, reach it. */
export type Addressee = { name: string | null; jobTitle: string };

/**
 * The template's ask: the claims quoted as they were recorded, which is recruiter wording and may come from interview
 * notes. A message that still holds it is the unedited template, and is never sent (AIV-P1-039).
 */
export const templateAsk = (t: MessageText, jobTitle: string, claims: string[]) =>
  [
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
 * phrases (the template), each claim is quoted as it was recorded. `list` joins words as the locale does.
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
    : templateAsk(t, jobTitle, draft.claims);
  return [greeting, ask, t('close')].join('\n\n');
}
