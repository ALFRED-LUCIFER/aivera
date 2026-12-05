import { contentTypeFor, UPLOAD_LIMITS } from '@credalent/files';
import type { getTranslations } from '@credalent/i18n';
import { z } from 'zod';
import { RIGHT_TO_PROCESS_KEY } from '@/features/add-applicants/domain/addApplicants';

// add_cvs_from_chat (AIV-P1-232): CVs attached in ChatGPT, which passes each as a file object of the tool's
// `openai/fileParams` field. A file's name and download URL are candidate data: never logged, stored or returned; the
// result names files by the host's opaque file id only.

type T = Awaited<ReturnType<typeof getTranslations>>;

/** At most 20 files a call, so fetching them fits the host's time limit; scanning finishes after the response. */
const CHAT_CVS_MAX = 20;

const chatFile = z.object({
  download_url: z.url(),
  file_id: z.string().min(1).max(200),
  mime_type: z.string().max(200).optional(),
  // Read only for its extension when the host sends no type; never logged, stored or returned.
  file_name: z.string().max(1000).optional(),
  // Bytes, when a host reports it; the fetch guard's 10 MB limit holds either way.
  size: z.number().int().nonnegative().optional(),
});
type ChatFile = z.output<typeof chatFile>;

export const addCvsFromChatInput = z.strictObject({
  jobId: z.uuid(),
  files: z.array(chatFile).min(1).max(CHAT_CVS_MAX),
});

/** ChatGPT hands the tool its attached files in this field (Apps SDK file params). */
export const CHAT_CVS_META = { 'openai/fileParams': ['files'] };

/**
 * The confirmation is bound to the job, the host's file ids and the kind each was previewed as: a host may give the
 * confirm call fresh download URLs for the same files, and a URL or file name is never stored, even hashed.
 */
export const chatCvsConfirms = ({ jobId, files }: z.output<typeof addCvsFromChatInput>) => ({
  jobId,
  files: files.map((f) => ({ file_id: f.file_id, kind: cvKind(f) })),
});

const PDF = contentTypeFor('cv.pdf');
const WORD = contentTypeFor('cv.docx');

/** The file's CV kind when it is within the `cv` purpose limits ("PDF or Word, up to 10 MB."), else null. */
export function cvKind(file: ChatFile): 'pdf' | 'word' | null {
  const type = file.mime_type?.split(';')[0]?.trim().toLowerCase() || contentTypeFor(file.file_name ?? '');
  if (file.size !== undefined && (file.size === 0 || file.size > UPLOAD_LIMITS.cv.maxBytes)) return null;
  return type === PDF ? 'pdf' : type === WORD ? 'word' : null;
}

export const addCvsFromChatOutput = z.object({
  files: z.array(z.object({ fileId: z.string(), kind: z.enum(['pdf', 'word']).nullable(), accepted: z.boolean() })),
  confirmationId: z.uuid().optional(),
  // The confirm call's: how many are being added, and how many could not be fetched.
  adding: z.number().int().nonnegative().optional(),
  notFetched: z.number().int().nonnegative().optional(),
  summary: z.string(),
});

const filesOf = (files: readonly ChatFile[]) =>
  files.map((f) => ({ fileId: f.file_id, kind: cvKind(f), accepted: cvKind(f) !== null }));

/** The preview (ADR-021 point 3): the files by count and type, the responsibility statement, and any left out. */
export function chatCvsPreview(t: T, title: string, files: readonly ChatFile[]) {
  const listed = filesOf(files);
  const kinds = listed.filter((f) => f.accepted);
  const pdf = kinds.filter((f) => f.kind === 'pdf').length;
  const types = [
    pdf > 0 && t('mcp.chatCvs.pdf', { count: pdf }),
    kinds.length - pdf > 0 && t('mcp.chatCvs.word', { count: kinds.length - pdf }),
  ].filter(Boolean);
  const left = listed.length - kinds.length;
  return {
    files: listed,
    summary: [
      t('mcp.chatCvs.preview', { count: kinds.length, types: types.join(', '), title }),
      // The statement's key is the one the batch records (AIV-P1-104), so the two never drift apart.
      t(RIGHT_TO_PROCESS_KEY, { title }),
      left > 0 && t('mcp.chatCvs.leftOut', { count: left, limits: t('files.limits.cv') }),
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/** The confirm call's result: being added once scanned, and the files that could not be fetched or were left out. */
export function chatCvsAdded(t: T, title: string, files: readonly ChatFile[], adding: number) {
  const listed = filesOf(files);
  const notFetched = listed.filter((f) => f.accepted).length - adding;
  const left = listed.length - listed.filter((f) => f.accepted).length;
  return {
    files: listed,
    adding,
    notFetched,
    summary: [
      t('mcp.chatCvs.adding', { count: adding, title }),
      notFetched > 0 && t('mcp.chatCvs.notFetched', { count: notFetched }),
      left > 0 && t('mcp.chatCvs.leftOut', { count: left, limits: t('files.limits.cv') }),
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
