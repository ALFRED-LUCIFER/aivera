'use client';

import { useTranslations } from '@credalent/i18n/react';
import { SupportingMetrics } from '@/features/insights/components/SupportingMetrics.tsx';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// The error itself is not shown or logged here: its message may carry data; the server log has it by digest.
export default function ValueError({ retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations();
  return (
    <>
      <PageHeader title={t('shell.nav.value')} />
      <SupportingMetrics view={{ status: 'error', onRetry: retry }} />
    </>
  );
}
