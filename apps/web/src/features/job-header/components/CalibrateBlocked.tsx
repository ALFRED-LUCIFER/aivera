'use client';

import { useTranslations } from '@credalent/i18n/react';
import { StatusBadge, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { jobPageHref } from '../domain/jobHeader.ts';

/**
 * The Calibrate stage until AIV-P2-071 builds its page (AIV-P1-279): blocked, with its icon and word, and the step
 * that moves the job on. When that page ships, its real precondition replaces this line.
 */
export function CalibrateBlocked({ jobId }: { jobId: string }) {
  const t = useTranslations('jobHeader.calibrate');
  return (
    <div className="flex flex-col items-start gap-3">
      <StatusBadge status="needsValidation" label={t('blocked')} />
      <p className="text-body text-text-2">{t('notAvailable')}</p>
      <Link href={jobPageHref(jobId, 'interviews') as Route} className={buttonClassName('secondary')}>
        {t('goToInterviews')}
      </Link>
    </div>
  );
}
