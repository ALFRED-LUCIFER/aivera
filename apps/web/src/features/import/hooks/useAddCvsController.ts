import { useAddApplicantsController } from '@/features/add-applicants';
import { useLiveRefresh } from '@/features/evidence-profile';

/**
 * Add CVs in Simple mode (AIV-P1-267): files dropped or chosen open the Add CVs dialog with them, its upload, check and
 * confirmation unchanged; while CVs are assessed the page refreshes its counts on its own (useLiveRefresh).
 */
export function useAddCvsController(jobId: string, reading: boolean) {
  const upload = useAddApplicantsController(jobId);
  useLiveRefresh(reading);
  return {
    upload,
    onFiles(files: File[]) {
      upload.onOpenChange(true);
      upload.onSelectCvs(files);
    },
  };
}
