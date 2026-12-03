import { createAudit } from '@credalent/audit/composition';
import { createBlobStore, createApplyUploads } from '@credalent/files/composition';
import type { ApplyReads } from '@credalent/jobs';
import { createApplyReads } from '@credalent/jobs/composition';
import type { CandidateSite } from '@credalent/workspaces';
import { createCandidateSite } from '@credalent/workspaces/composition';
import { getDb } from './db';
import { env } from './env';

// The candidate site's apply form (AIV-P3-008): no member and, for a guest, no account. Server-side only; the form's
// actions check the slug names an open job before anything here runs.

let reads: ApplyReads | undefined;
/** The open job at a public slug, with the two competencies the form asks links for; read as aivera_public then as the workspace. */
export const getApplyReads = (): ApplyReads => (reads ??= createApplyReads(getDb()));

let site: CandidateSite | undefined;
/** The workspace's scoped transaction for an application: a fixed actor, never a member. */
export const getCandidateSite = (): CandidateSite => (site ??= createCandidateSite(getDb(), createAudit(getDb())));

let uploads: ReturnType<typeof createApplyUploads> | null | undefined;
/** CV uploads of the apply form; null when this environment has no storage account, so no upload is offered. */
export function getApplyUploads(): ReturnType<typeof createApplyUploads> | null {
  if (uploads !== undefined) return uploads;
  const { AZURE_STORAGE_BLOB_URL: url, MALWARE_SCANNING } = env();
  uploads = url
    ? createApplyUploads({ db: getDb(), blobs: createBlobStore({ url }), malwareScanning: MALWARE_SCANNING === 'on' })
    : null;
  return uploads;
}
