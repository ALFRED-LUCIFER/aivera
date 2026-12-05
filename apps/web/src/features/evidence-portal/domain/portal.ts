import type { PortalAnswer, PortalView } from '@credalent/evidence';
import { UPLOAD_LIMITS } from '@credalent/files';
import { z } from 'zod';
import type { DirectUpload } from '@/features/files/domain/files.ts';

// The candidate upload portal (AIV-P1-041), at /r/[token]. Pure.

/** The link's token as `sendRequest` makes it: 32 random bytes, base64url. Anything else opens nothing. */
/** The longest note per item (AIV-P1-286): the evidence module's NOTE_MAX, which this client code cannot import. */
export const NOTE_MAX = 2000;

export const portalToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const answer = z.strictObject({
  competencyId: z.uuid(),
  link: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .nullable(),
  fileId: z.uuid().nullable(),
  interview: z.boolean(),
  /** A short note on how they did it (AIV-P1-286): trimmed; blank is none. */
  note: z
    .string()
    .trim()
    .max(NOTE_MAX)
    .transform((note) => note || null)
    .nullable()
    .default(null),
});

/**
 * A login GitHub would accept, as typed (AIV-P1-187): letters, numbers and single hyphens, up to 39, no hyphen at
 * either end. The browser's check before sending; the evidence module checks it again and keeps it lower-cased.
 */
export const isGitHubLogin = (login: string) => /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login);

/** "Send to the hiring team" (`send`) or "Save and finish later", validated again on the server (AGENTS.md 3.7). */
export const saveInput = z.strictObject({
  token: portalToken,
  answers: z.array(answer).max(20),
  send: z.boolean(),
  /** The GitHub login she confirms (AIV-P1-187); the module checks it is one GitHub would accept. */
  login: z.string().max(100).nullable().optional(),
});

/** The portal's own upload limit message: "Files can be up to 20 MB." */
export const PORTAL_MAX_BYTES = UPLOAD_LIMITS.portal.maxBytes;

/**
 * Files one link may upload: 2 per item, pooled across the request (2 × items in all), so a link cannot fill storage;
 * a file replaced still counts.
 */
export const PORTAL_FILES_PER_ITEM = 2;

export type SaveResult = 'saved' | 'sent' | 'answered' | 'incomplete' | 'invalid' | 'gone' | 'limited' | 'failed';

/** "Delete what I sent" (AIV-P1-042), and where it is in the browser. */
export type DeleteResult = 'deleted' | 'gone' | 'limited' | 'failed';
export type DeletePhase = 'idle' | 'confirming' | 'deleting' | DeleteResult;

/** The answered page's view model: one deletion request, confirmed before it is made. */
export type SentModel = {
  phase: DeletePhase;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
};

export type PortalLoad = { status: 'open'; page: PortalView } | { status: 'gone' | 'limited' };

/** One item's fields in the browser. */
export type ItemState = {
  link: string;
  note: string;
  interview: boolean;
  /** The uploaded file once it is clean, or one saved earlier. */
  fileId: string | null;
  upload: DirectUpload;
  /** Over 20 MB: refused before anything is uploaded. */
  tooLarge: boolean;
};

export type Phase = 'editing' | 'saving' | 'sending' | SaveResult;

/** The portal's view model: answering a link (`preview` false), or a recruiter's preview, which submits nothing. */
export type PortalModel = {
  preview: boolean;
  items: Record<string, ItemState>;
  phase: Phase;
  accept: string;
  onLink: (competencyId: string, link: string) => void;
  onInterview: (competencyId: string, interview: boolean) => void;
  onNote: (competencyId: string, note: string) => void;
  onFile: (competencyId: string, file: File) => void;
  /** The GitHub login field (AIV-P1-187), and whether it holds one GitHub would refuse (shown after a try). */
  login: string;
  loginError: boolean;
  onLogin: (login: string) => void;
  onSave: () => void;
  onSend: () => void;
};

/** The fields as the saved answers left them. */
export const initialItems = (page: PortalView): Record<string, ItemState> =>
  Object.fromEntries(
    page.items.map(({ competencyId }) => {
      const saved = page.answers.find((a) => a.competencyId === competencyId);
      return [
        competencyId,
        {
          link: saved?.link ?? '',
          note: saved?.note ?? '',
          interview: saved?.interview ?? false,
          fileId: saved?.fileId ?? null,
          upload: { phase: 'idle' },
          tooLarge: false,
        },
      ];
    }),
  );

/** The answers to save: one per item that has anything, an empty link as none. */
export const answersOf = (items: Record<string, ItemState>): PortalAnswer[] =>
  Object.entries(items)
    .map(([competencyId, s]) => ({
      competencyId,
      link: s.link.trim() || null,
      fileId: s.fileId,
      interview: s.interview,
      note: s.note.trim() || null,
    }))
    .filter((a) => a.link !== null || a.fileId !== null || a.interview || a.note !== null);
