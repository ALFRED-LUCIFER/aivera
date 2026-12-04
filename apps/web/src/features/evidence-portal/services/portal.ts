'use server';

import type { FileStatus } from '@credalent/files';
import { FileError } from '@credalent/files';
import type { PortalScope } from '@credalent/evidence';
import { log } from '@credalent/observability';
import { unstable_rethrow } from 'next/navigation';
import { fileIdSchema, uploadRequestSchema, type RequestUploadResult } from '@/features/files/domain/files.ts';
import { getPortal, getPortalUploads } from '@/server/portal';
import { publicEntry } from '@/server/publicEntry';
import { PORTAL_FILES_PER_ITEM, portalToken, saveInput, type DeleteResult, type SaveResult } from '../domain/portal.ts';
import { portalAllowed } from './limit.ts';

// The upload portal's actions (AIV-P1-041). No session: the link's token is the only credential, and it opens only its
// own request, read and written in that request's workspace under row-level security. Nothing about the candidate,
// the answers or the token reaches a log (AGENTS.md 1.2).
const failed = (area: string, error: unknown) =>
  log.warn({ area: 'evidence-portal', 'error.type': error instanceof Error ? error.name : 'unknown' }, area);

/** "Save and finish later" keeps the answers against the link; "Send to the hiring team" sends them. */
export const savePortalAnswers = publicEntry(
  "the link's token is the only credential: it saves only its own request's answers, in its own workspace",
  async (input: unknown): Promise<SaveResult> => {
    if (!(await portalAllowed())) return 'limited';
    const parsed = saveInput.safeParse(input);
    if (!parsed.success) return 'invalid';
    const { token, answers, send, login = null } = parsed.data;
    try {
      return (await getPortal().saveAnswers(token, answers, send, login)) ?? 'gone';
    } catch (error) {
      unstable_rethrow(error);
      failed('portal answers not saved', error);
      return 'failed';
    }
  },
);

/**
 * "Delete what I sent" (AIV-P1-042): the candidate's deletion request through the link of a request already answered.
 * `gone` for any other link, with nothing about why.
 */
export const deletePortalSubmission = publicEntry(
  "the link's token is the only credential: it deletes only what its own request's candidate sent, in its own workspace",
  async (token: unknown): Promise<DeleteResult> => {
    if (!(await portalAllowed())) return 'limited';
    const parsed = portalToken.safeParse(token);
    if (!parsed.success) return 'gone';
    try {
      return (await getPortal().deleteSubmission(parsed.data)) ?? 'gone';
    } catch (error) {
      unstable_rethrow(error);
      failed('portal submission not deleted', error);
      return 'failed';
    }
  },
);

type Uploads = NonNullable<ReturnType<typeof getPortalUploads>>;
/** Runs `work` as this link's uploader (the request), or null for a dead link or an environment with no storage. */
async function asUploader<T>(
  token: unknown,
  work: (uploads: Uploads, u: Parameters<Uploads['getStatus']>[0], request: PortalScope['request']) => Promise<T>,
): Promise<T | null> {
  const uploads = getPortalUploads();
  const parsed = portalToken.safeParse(token);
  if (!uploads || !parsed.success || !(await portalAllowed())) return null;
  const done = await getPortal().withToken(parsed.data, ({ tx, workspaceId, request }) =>
    work(uploads, { tx, workspaceId, userId: request.id }, request),
  );
  return done?.value ?? null;
}

/** Checks the limits and returns the SAS URL the browser PUTs the file to (AIV-P0-016), as a `portal` file. */
export const requestPortalUpload = publicEntry(
  "the link's token is the only credential: it uploads only as its own request, in its own workspace",
  async (token: unknown, input: unknown): Promise<RequestUploadResult> => {
    const request = uploadRequestSchema.safeParse(input);
    if (!request.success) return { ok: false, error: 'failed' };
    try {
      const ticket = await asUploader(token, (uploads, u, { items }) =>
        uploads.requestUpload(u, request.data, items.length * PORTAL_FILES_PER_ITEM),
      );
      return ticket ? { ok: true, fileId: ticket.fileId, uploadUrl: ticket.uploadUrl } : { ok: false, error: 'failed' };
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof FileError && (error.code === 'limits.evidence' || error.code === 'too_many'))
        return { ok: false, error: error.code === 'too_many' ? 'tooMany' : error.code };
      failed('portal upload request failed', error);
      return { ok: false, error: 'failed' };
    }
  },
);

/** The browser finished its PUT: settled here where scanning is off (dev only), otherwise the scan's status so far. */
export const completePortalUpload = publicEntry(
  "the link's token is the only credential: it settles only its own request's upload",
  async (token: unknown, fileId: unknown): Promise<FileStatus | null> => {
    const id = fileIdSchema.safeParse(fileId);
    return id.success ? asUploader(token, (uploads, u) => uploads.complete(u, id.data)) : null;
  },
);

/** This link's own upload's status, while the scan runs. */
export const portalUploadStatus = publicEntry(
  "the link's token is the only credential: it reads only its own request's upload status",
  async (token: unknown, fileId: unknown): Promise<FileStatus | null> => {
    const id = fileIdSchema.safeParse(fileId);
    return id.success ? asUploader(token, (uploads, u) => uploads.getStatus(u, id.data)) : null;
  },
);
