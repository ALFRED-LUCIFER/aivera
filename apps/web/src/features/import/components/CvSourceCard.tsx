'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, UploadIcon } from '@credalent/ui';
import type { ComponentProps } from 'react';
import { AddApplicantsDialog } from '@/features/add-applicants';

/**
 * The Import artboard's "From CV files" card (AIV-P1-101): its icon, title, `body` and the "Add CVs" button that opens
 * the Add CVs dialog. Shown on the CV upload link's page (AIV-P1-231); a job's Add CVs page is Simple mode's drop zone
 * (AIV-P1-267).
 */
export function CvSourceCard({
  body,
  upload,
  level = 3,
  className = 'min-w-0 max-w-sm flex-[1_1_190px]',
}: {
  body: string;
  upload: Omit<ComponentProps<typeof AddApplicantsDialog>, 'trigger'>;
  /** Its title's heading level: 3 under the Import page's section heading, 2 on a page of its own. */
  level?: 2 | 3;
  className?: string;
}) {
  const t = useTranslations('import.upload');
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <Card className={className}>
      <div className="flex flex-col gap-2.5">
        <span className="grid size-8 flex-none place-items-center rounded-control bg-surface-subtle text-text-2">
          <UploadIcon className="size-4 stroke-[1.75]" />
        </span>
        <Heading className="text-card text-text">{t('title')}</Heading>
        <p className="text-meta text-text-2">{body}</p>
        <div>
          <AddApplicantsDialog
            {...upload}
            trigger={
              <Button variant="primary" size="compact">
                {t('button')}
              </Button>
            }
          />
        </div>
      </div>
    </Card>
  );
}
