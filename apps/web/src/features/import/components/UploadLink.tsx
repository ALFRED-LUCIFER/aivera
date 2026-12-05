'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, SuccessBanner } from '@credalent/ui';
import type { ComponentProps } from 'react';
import type { AddApplicantsDialog } from '@/features/add-applicants';
import { CvSourceCard } from './CvSourceCard.tsx';

// The CV upload link's page (AIV-P1-231), opened from ChatGPT or Claude. Its screen is the Import artboard's upload area
// and batch confirmation (Import.dc.html): the Import page's own "From CV files" card (CvSourceCard) and the Add CVs
// dialog behind its button. Deviations from the Import artboard and page:
// - no job picker and no intro card: the link is for one job, named in the title; the card's title is an h2, the page
//   having no section heading above it;
// - the card's body says the CVs go straight to Credalent, never through the chat, and that the link works once, in
//   place of the Import card's "Links to repositories, portfolios and write-ups are found automatically.";
// - the dialog's "From a CSV or Excel file" link is left out: the link adds CVs only, and the sheet import is a page
//   of the job, reached in Credalent;
// - after the batch, a line under the title says "N CVs added to <job>." and asks the assistant for the ranking, as the
//   ticket words it, while the dialog keeps its own "people added" line and its "Go to ranking" button for a recruiter
//   who carries on in Credalent;
// - an expired, used, forged or another member's link shows one sentence in place of the card.

type Upload = Omit<ComponentProps<typeof AddApplicantsDialog>, 'trigger' | 'jobTitle'>;

export type UploadLinkProps = {
  /** Null when the link is expired, used, forged or not this member's. */
  jobTitle: string | null;
  /** How many CVs the link's batch added; null before it. */
  added: number | null;
  upload: Upload;
};

export function UploadLink({ jobTitle, added, upload }: UploadLinkProps) {
  const t = useTranslations('uploadLink');
  return (
    <div className="flex max-w-3xl flex-col items-start gap-4">
      {/* Mounted empty, so the line is announced when the batch is added. */}
      <SuccessBanner>{added !== null && jobTitle && t('added', { count: added, title: jobTitle })}</SuccessBanner>
      {jobTitle === null ? (
        <p role="alert" className="text-body text-text">
          {t('unavailable')}
        </p>
      ) : (
        (added === null || upload.open) && (
          <CvSourceCard
            body={t('intro')}
            level={2}
            className="w-full max-w-sm"
            upload={{ ...upload, jobTitle, sheetHref: undefined }}
          />
        )
      )}
    </div>
  );
}

/** error.tsx: the link could not be read; a way to try again. The error itself is not shown: it may carry data. */
export function UploadLinkFailed({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('uploadLink');
  return (
    <div role="alert" className="flex flex-col items-start gap-3">
      <p className="text-body text-text">{t('loadFailed')}</p>
      <Button onClick={onRetry}>{t('retry')}</Button>
    </div>
  );
}
