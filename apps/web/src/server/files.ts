import { createAudit } from '@credalent/audit/composition';
import type { FilesContract } from '@credalent/files';
import { createBlobStore, createCleanFileReader, createCvLinkFetcher, createFiles } from '@credalent/files/composition';
import { getDb } from './db';
import { env } from './env';
import { getWorkspaces } from './workspace';

let files: FilesContract | undefined;

/**
 * The app's files module (AIV-P0-016), signed in to Blob storage with the app identity; null when this environment
 * has no storage account, so no upload or download is offered.
 */
export function getFiles(): { files: FilesContract; malwareScanning: boolean } | null {
  const { AZURE_STORAGE_BLOB_URL: url, MALWARE_SCANNING } = env();
  if (!url) return null;
  const malwareScanning = MALWARE_SCANNING === 'on';
  files ??= createFiles({
    db: getDb(),
    workspaces: getWorkspaces(),
    audit: createAudit(getDb()),
    // The identity's client id comes from AZURE_CLIENT_ID, which DefaultAzureCredential reads itself.
    blobs: createBlobStore({ url }),
    malwareScanning,
  });
  return { files, malwareScanning };
}

let logoReader: ReturnType<typeof createCleanFileReader> | undefined;

/**
 * Reads a clean file's bytes in the request's workspace-scoped transaction (AIV-P2-077): the workspace logo, checked
 * before a save and served by /api/branding/logo. Null when this environment has no storage account.
 */
export function getCleanFileReader() {
  const { AZURE_STORAGE_BLOB_URL: url } = env();
  if (!url) return null;
  logoReader ??= createCleanFileReader(createBlobStore({ url }));
  return logoReader;
}

let cvLinkFetcher: ReturnType<typeof createCvLinkFetcher> | undefined;

/**
 * Fetches a CV from a URL behind the files module's SSRF guard (`CV_FETCH_LIMITS`) and stores it in quarantine as a
 * pending `cv` uploaded by the given user (AIV-P1-232: CVs attached in ChatGPT). Null when this environment has no
 * storage account.
 */
export function getCvLinkFetcher() {
  const { AZURE_STORAGE_BLOB_URL: url, MALWARE_SCANNING } = env();
  if (!url) return null;
  cvLinkFetcher ??= createCvLinkFetcher({
    db: getDb(),
    blobs: createBlobStore({ url }),
    malwareScanning: MALWARE_SCANNING === 'on',
  });
  return cvLinkFetcher;
}
