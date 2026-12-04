import { useMemo, useState } from 'react';
import { uploadFile } from '@/features/files';
import type { AddApplicantsInput } from '../domain/addApplicants.ts';
import { addApplicantsByLink, checkCvs } from '../services/addApplicants.ts';
import { useAddApplicantsController } from './useAddApplicantsController.ts';

/**
 * The CV upload link's page (AIV-P1-231): the Add CVs dialog and its controller as the Import page has them, with the
 * save going through the link, whose stored job the server uses. `added` is the number of CVs its batch added, kept
 * here so it outlives the dialog and the page's refresh, which then reads the link as used.
 */
export function useUploadLinkController(jobId: string, token: string) {
  const [added, setAdded] = useState<number | null>(null);
  const services = useMemo(
    () => ({
      checkCvs,
      uploadFile,
      addApplicants: async ({ rightToProcessConfirmed, source, fileIds, batchId }: AddApplicantsInput) => {
        const result = await addApplicantsByLink({ token, rightToProcessConfirmed, source, fileIds, batchId });
        if (result.ok) setAdded(result.applications.length);
        return result;
      },
    }),
    [token],
  );
  return { upload: useAddApplicantsController(jobId, services), added };
}
