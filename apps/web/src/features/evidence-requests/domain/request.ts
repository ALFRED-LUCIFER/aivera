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

/** One person's message in the preview. */
export type PreviewPerson = {
  requestId: string;
  name: string | null;
  message: string;
  /** Who wrote the message shown: the model, the template (the model did not), or a person's saved edit. */
  source: 'model' | 'template' | 'saved';
  /** How many competencies the request covers: one open claim each. */
  competencies: number;
};

/** The preview's view model: one person from a profile, or several from a bulk selection. */
export type RequestPreviewView = {
  status: 'idle' | 'drafting' | 'ready' | 'nothing' | 'alreadySent' | 'failed';
  people: PreviewPerson[];
  /** Whether the last edit was saved on its draft; null before any. */
  saved: boolean | null;
  /** Bumped on each opening, so the card starts fresh. */
  opened: number;
  onMessageChange: (requestId: string, message: string) => void;
  /** Saves an edited message on its draft. */
  onMessageBlur: (requestId: string) => void;
  onCancel: () => void;
};

/** The `evidenceRequests.message` strings, as the hook's translator gives them. */
export type MessageKey = 'greeting' | 'greetingUnnamed' | 'ask' | 'askTemplate' | 'numbered' | 'quoted' | 'close';
export type MessageText = (key: MessageKey, values?: Record<string, string | number>) => string;

/** The person and role the message is for: only these, and the draft's own parts, reach it. */
export type Addressee = { name: string | null; jobTitle: string };

// shortcut: the first word of the display name is taken as the first name ("Sara Al Qahtani" → "Sara"); store a
// preferred first name on the candidate if a pilot name reads wrong.
const firstNameOf = (name: string | null) => name?.trim().split(/\s+/)[0] || null;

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
    : [
        t('askTemplate', { jobTitle, count: draft.claims.length }),
        ...numbered(draft.claims.map((text) => t('quoted', { text }))),
      ].join('\n');
  // shortcut: the template quotes each claim as stored, which is recruiter wording (and may come from interview notes);
  // fine for a preview a person edits, but AIV-P1-039 must not send an unedited template as it stands.
  return [greeting, ask, t('close')].join('\n\n');
}
