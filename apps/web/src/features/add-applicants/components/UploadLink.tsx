'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, SuccessBanner, UploadIcon } from '@credalent/ui';
import { AddApplicantsDialog, type AddApplicantsDialogProps } from './AddApplicantsDialog.tsx';

// The CV upload link's page (AIV-P1-231), opened from ChatGPT or Claude. Its screen is the Import artboard's upload area
// and batch confirmation (Import.dc.html): the "From CV files" card as the Import page ports it (ImportSources), and the
// Add CVs dialog behind its button. Deviations from the Import artboard and page:
// - no job picker and no intro card: the link is for one job, named in the title;
// - the dialog's "From a CSV or Excel file" link is left out: the link adds CVs only, and the sheet import is a page
//   of the job, reached in Credalent;
// - after the batch, a line under the title says "N CVs added to <job>." and asks the assistant for the ranking, as the
//   ticket words it, while the dialog keeps its own "people added" line and its "Go to ranking" button for a recruiter
//   who carries on in Credalent;
// - an expired, used, forged or another member's link shows one sentence in place of the card.

export type UploadLinkProps = {
  /** Null when the link is expired, used, forged or not this member's. */
  jobTitle: string | null;
  /** How many CVs the link's batch added; null before it. */
  added: number | null;
  upload: Omit<AddApplicantsDialogProps, 'jobTitle'>;
};

export function UploadLink({ jobTitle, added, upload }: UploadLinkProps) {
  const t = useTranslations();
  return (
    <div className="flex max-w-3xl flex-col items-start gap-4">
      {/* Mounted empty, so the line is announced when the batch is added. */}
      <SuccessBanner>
        {added !== null && jobTitle && t('uploadLink.added', { count: added, title: jobTitle })}
      </SuccessBanner>
      {jobTitle === null ? (
        <p role="alert" className="text-body text-text">
          {t('uploadLink.unavailable')}
        </p>
      ) : (
        (added === null || upload.open) && (
          <Card className="w-full max-w-sm">
            <div className="flex flex-col gap-2.5">
              <span className="grid size-8 flex-none place-items-center rounded-control bg-surface-subtle text-text-2">
                <UploadIcon className="size-4 stroke-[1.75]" />
              </span>
              <h2 className="text-card text-text">{t('import.upload.title')}</h2>
              <p className="text-meta text-text-2">{t('uploadLink.intro')}</p>
              <div>
                <AddApplicantsDialog
                  {...upload}
                  jobTitle={jobTitle}
                  sheetHref={undefined}
                  trigger={
                    <Button variant="primary" size="compact">
                      {t('import.upload.button')}
                    </Button>
                  }
                />
              </div>
            </div>
          </Card>
        )
      )}
    </div>
  );
}
