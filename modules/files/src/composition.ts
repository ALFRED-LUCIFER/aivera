// Builds the files module for an app (ADR-002: only apps and tests import this).
// Not the @credalent/db index: it also exports the migrator, whose module paths do not resolve inside a Next.js bundle.
import type { AuditContract } from '@credalent/audit';
import type { Db, Tx } from '@credalent/db/client';
import { enqueue } from '@credalent/db/outbox';
import { uuidv7 } from '@credalent/db/uuidv7';
import { withCandidateAccount, withWorkspace } from '@credalent/db/with-workspace';
import type { WorkspacesContract } from '@credalent/workspaces';
import { filesUseCases, readCleanFile, type BlobStore, type Uploader } from './application/files.ts';
import { FileError, type UploadRequest } from './domain/files.ts';
import { FileCleanV1, FileRejectedV1, type FilesContract } from './contracts/index.ts';
import { createCvFetcher, type Resolve } from './infrastructure/cvFetch.ts';
import { cvContentType } from './domain/fetchGuard.ts';
import { fileStore } from './infrastructure/repository.ts';
import { parseScanResult } from './infrastructure/scanResult.ts';
import { outbox } from './infrastructure/schema.ts';

export { createBlobStore, type BlobStoreConfig } from './infrastructure/blobs.ts';
// The guarded fetch alone, for its tests (tests/integration/src/cv-link-fetch.test.ts).
export { createCvFetcher, type Resolve } from './infrastructure/cvFetch.ts';
export type { BlobStore } from './application/files.ts';

/** The Service Bus queue Event Grid delivers Defender's scan results to (infra/modules/storage.bicep). */
export const SCAN_RESULTS_QUEUE = 'malware-scan-results';

/**
 * `malwareScanning` comes from the app's validated environment (MALWARE_SCANNING; required on in the pilot and
 * production). `now` is the injected clock (AGENTS.md 3.9).
 */
export function createFiles(config: {
  db: Db;
  workspaces: Pick<WorkspacesContract, 'authorize'>;
  /** Every read link issued is audited (AIV-P1-045); required, so no app can build the module without it. */
  audit: Pick<AuditContract, 'record'>;
  blobs: BlobStore;
  malwareScanning: boolean;
  now?: () => Date;
}): FilesContract {
  // Never on the contract: the uploader's calls are unauthorised (createPortalUploads).
  const { uploader: _uploader, ...useCases } = buildUseCases(config);
  return {
    ...useCases,
    async handleScanResult(body) {
      const result = parseScanResult(body);
      if (result) await useCases.applyScanResult(result.target, result.verdict);
    },
  };
}

function buildUseCases(config: Parameters<typeof createFiles>[0]) {
  const { db, workspaces, audit, blobs, malwareScanning } = config;
  const now = config.now ?? (() => new Date());
  return filesUseCases({
    storeFor: fileStore,
    blobs,
    inScope: (owner, work) =>
      'workspaceId' in owner
        ? withWorkspace(db, owner.workspaceId, work)
        : withCandidateAccount(db, owner.candidateAccountId, work),
    publishSettled: (tx, file, status) => {
      const input = { workspaceId: file.workspaceId, dedupeKey: `file:${file.id}`, occurredAt: now() };
      return status === 'clean'
        ? enqueue(tx, outbox, FileCleanV1, { ...input, payload: { fileId: file.id } })
        : enqueue(tx, outbox, FileRejectedV1, { ...input, payload: { fileId: file.id, reason: status } });
    },
    authorize: (ctx, action) => workspaces.authorize(ctx, action),
    audit: (ctx, entry) =>
      audit.record({ tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } }, entry),
    malwareScanning,
    newId: uuidv7,
    now,
  });
}

/**
 * Uploads through the evidence portal (AIV-P1-041), where the token, not a member, authorised the call: the evidence
 * request's id is the uploader, in the token's workspace-scoped transaction. Only `portal` files, at most 20 MB
 * (`checkUpload`, again on the stored blob when it settles). The caller checks the token first; nothing here does.
 */
export function createPortalUploads(config: { db: Db; blobs: BlobStore; malwareScanning: boolean; now?: () => Date }) {
  const { uploader } = buildUseCases({
    ...config,
    // No member: nothing here authorises or audits; the files module's member calls are not offered.
    workspaces: { authorize: () => Promise.reject(new Error('no member on the portal')) },
    audit: { record: () => Promise.reject(new Error('no member on the portal')) },
  });
  return {
    /** Refused with `FileError('too_many')` once this uploader has `max` files, so one link cannot fill storage. */
    async requestUpload(u: Uploader, input: Omit<UploadRequest, 'purpose'>, max: number) {
      // The caller holds the request row's lock (the portal's withToken), so the count and the insert cannot race.
      if ((await uploader.countUploads(u)) >= max) throw new FileError('too_many');
      return uploader.requestUpload(u, { ...input, purpose: 'portal' });
    },
    getStatus: uploader.getStatus,
    /** Dev only, as `markCleanWithoutScan`; with scanning on, the status the scan left. */
    complete: (u: Uploader, fileId: string) =>
      config.malwareScanning ? uploader.getStatus(u, fileId) : uploader.markCleanWithoutScan(u, fileId),
    /** True only for a clean `portal` file of this uploader. */
    isClean: async (u: Uploader, fileId: string) => (await uploader.findCleanUpload(u, fileId))?.purpose === 'portal',
    /** Deletes every file of this uploader, blob and record, and returns how many (AIV-P1-042). */
    deleteUploads: uploader.deleteUploads,
  };
}

/** The most CV files one apply form's key may upload, so one key cannot fill storage (AIV-P3-008). */
export const APPLY_FILES_PER_KEY = 3;

/**
 * CV uploads from the candidate site's apply form (AIV-P3-008), where a guest has no member and no account: the
 * form's random `applyKey` is the uploader, in the job's workspace-scoped transaction. Only `cv` files (10 MB, PDF or
 * Word), at most `APPLY_FILES_PER_KEY` per key. The caller has checked the job is published; nothing here does.
 * shortcut: nothing deletes the files of a form that was never sent, and a client can mint any number of keys; the web
 * app rate limits the actions per address, and unsent uploads should be swept if pilot storage shows it matters.
 */
export function createApplyUploads(config: { db: Db; blobs: BlobStore; malwareScanning: boolean; now?: () => Date }) {
  const { uploader } = buildUseCases({
    ...config,
    workspaces: { authorize: () => Promise.reject(new Error('no member on the apply form')) },
    audit: { record: () => Promise.reject(new Error('no member on the apply form')) },
  });
  return {
    /** Runs `work` as this form's uploader in the workspace's row-level security scope. */
    inUploader: <T>(workspaceId: string, applyKey: string, work: (u: Uploader) => Promise<T>) =>
      withWorkspace(config.db, workspaceId, (tx) => work({ tx, workspaceId, userId: applyKey })),
    /** Refused with `FileError('too_many')` once the key has `APPLY_FILES_PER_KEY` files. */
    async requestUpload(u: Uploader, input: Omit<UploadRequest, 'purpose'>) {
      if ((await uploader.countUploads(u)) >= APPLY_FILES_PER_KEY) throw new FileError('too_many');
      return uploader.requestUpload(u, { ...input, purpose: 'cv' });
    },
    getStatus: uploader.getStatus,
    /** Dev only, as `markCleanWithoutScan`; with scanning on, the status the scan left. */
    complete: (u: Uploader, fileId: string) =>
      config.malwareScanning ? uploader.getStatus(u, fileId) : uploader.markCleanWithoutScan(u, fileId),
    /** The hash of this key's own clean `cv` file, or null for any other file, state or uploader. */
    async cleanCvHash(u: Uploader, fileId: string): Promise<string | null> {
      const file = await uploader.findCleanUpload(u, fileId);
      return file?.purpose === 'cv' ? file.sha256 : null;
    },
  };
}

/**
 * The worker's fetch of a CV link from an imported sheet (AIV-P1-103): the SSRF-guarded GET, then the file stored as a
 * pending `cv` in quarantine for Defender's scan (settled at once where scanning is off, dev only), as if `uploadedBy`
 * had uploaded it. The file id, or null when the link was refused, unreadable, or not a PDF or Word file within the CV
 * limits. `resolve` is for tests only.
 */
export function createCvLinkFetcher(config: {
  db: Db;
  blobs: BlobStore;
  malwareScanning: boolean;
  now?: () => Date;
  resolve?: Resolve;
}) {
  const fetchCv = createCvFetcher(config.resolve ? { resolve: config.resolve } : {});
  const files = buildUseCases({
    ...config,
    // A fetch has no member: every request-context call is refused, and nothing here audits.
    workspaces: { authorize: () => Promise.reject(new Error('no request context in the worker')) },
    audit: { record: () => Promise.reject(new Error('no request context in the worker')) },
  });
  return async (workspaceId: string, uploadedBy: string, url: string): Promise<string | null> => {
    const fetched = await fetchCv(url);
    const contentType = fetched && cvContentType(fetched.contentType, fetched.data);
    return fetched && contentType ? files.storeFetchedCv(workspaceId, uploadedBy, fetched.data, contentType) : null;
  };
}

/**
 * A workspace file's purpose (`cv`, `evidence`, `portal`), or null when the workspace has no such file, read as the
 * system in a worker job's workspace-scoped transaction (the evidence module's arrival handler, AIV-P1-079).
 */
export const readFilePurposeAsSystem = async (tx: Tx, workspaceId: string, fileId: string) =>
  (await fileStore(tx).find({ workspaceId }, fileId))?.purpose ?? null;

/** `readCleanFile` over the worker's transaction (CV parsing, AIV-P1-025). */
export function createCleanFileReader(blobs: Pick<BlobStore, 'read'>) {
  return (tx: Tx, workspaceId: string, fileId: string) =>
    readCleanFile({ storeFor: fileStore, blobs }, tx, workspaceId, fileId);
}
