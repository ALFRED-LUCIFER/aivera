'use client';

import { useTranslations } from '@credalent/i18n/react';
import { SuccessBanner } from '@credalent/ui';
import { AddApplicantsDialog, type AddApplicantsDialogProps } from './AddApplicantsDialog.tsx';

// The CV upload link's page (AIV-P1-231), opened from ChatGPT or Claude. Its screen is the Import artboard's upload area
// and batch confirmation (Import.dc.html), which are the Add CVs dialog, rendered here as the Import page renders it.
// Deviations from the Import artboard: the page shows only the upload, not the other sources (sheet, careers page),
// because the link adds CVs to one job and nothing else; the batch's line under the title says "CVs added" and asks the
// assistant for the ranking, as the ticket words it, while the dialog keeps its own "people added" line.

export type UploadLinkProps = {
  /** Null when the link is expired, used, forged or not this member's. */
  jobTitle: string | null;
  /** How many CVs the link's batch added; null before it. */
  added: number | null;
  upload: Omit<AddApplicantsDialogProps, 'jobTitle'>;
};

export function UploadLink({ jobTitle, added, upload }: UploadLinkProps) {
  const t = useTranslations('uploadLink');
  return (
    <div className="flex max-w-3xl flex-col items-start gap-4">
      {/* Mounted empty, so the line is announced when the batch is added. */}
      <SuccessBanner>{added !== null && jobTitle && t('added', { count: added, title: jobTitle })}</SuccessBanner>
      {jobTitle === null && (
        <p role="alert" className="text-body text-text">
          {t('unavailable')}
        </p>
      )}
      {jobTitle !== null && added === null && <p className="text-body text-text-2">{t('intro')}</p>}
      {/* The dialog stays while it is open, so its own result shows until it is closed. */}
      {jobTitle !== null && (added === null || upload.open) && <AddApplicantsDialog {...upload} jobTitle={jobTitle} />}
    </div>
  );
}
