import { createAudit } from '@credalent/audit/composition';
import { readPersonAsSystem } from '@credalent/candidates/composition';
import type { EvidencePortal } from '@credalent/evidence';
import { createEvidencePortal } from '@credalent/evidence/composition';
import { createBlobStore, createPortalUploads } from '@credalent/files/composition';
import { createApprovedRubricReads, readJobTitleAsSystem } from '@credalent/jobs/composition';
import { workspaceActiveAsSystem } from '@credalent/workspaces/composition';
import { getDb } from './db';
import { env } from './env';

let portal: EvidencePortal | undefined;
let uploads: ReturnType<typeof createPortalUploads> | null | undefined;

/** The upload portal's uploads (AIV-P1-041); null when this environment has no storage account, so none is offered. */
export function getPortalUploads(): ReturnType<typeof createPortalUploads> | null {
  if (uploads !== undefined) return uploads;
  const { AZURE_STORAGE_BLOB_URL: url, MALWARE_SCANNING } = env();
  uploads = url
    ? createPortalUploads({ db: getDb(), blobs: createBlobStore({ url }), malwareScanning: MALWARE_SCANNING === 'on' })
    : null;
  return uploads;
}

/** The candidate upload portal (AIV-P1-041): no session; the link's token is the only credential. */
export const getPortal = (): EvidencePortal =>
  (portal ??= createEvidencePortal({
    db: getDb(),
    readPerson: readPersonAsSystem,
    readJobTitle: readJobTitleAsSystem,
    readCompetencies: async (tx, workspaceId, jobId) =>
      (await createApprovedRubricReads().approvedRubric(tx, workspaceId, jobId))?.competencies ?? [],
    cleanPortalFile: async (tx, workspaceId, requestId, fileId) =>
      (await getPortalUploads()?.isClean({ tx, workspaceId, userId: requestId }, fileId)) ?? false,
    workspaceActive: workspaceActiveAsSystem,
    // With no storage account nothing could be uploaded, so there is nothing to delete.
    deletePortalFiles: async (tx, workspaceId, requestId) =>
      (await getPortalUploads()?.deleteUploads({ tx, workspaceId, userId: requestId })) ?? 0,
    audit: createAudit(getDb()),
  }));
