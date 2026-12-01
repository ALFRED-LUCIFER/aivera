'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button } from '@credalent/ui';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// The error itself is not shown or logged here: its message may carry data; the server log has it by digest.
export default function QualityError({ retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('ops.quality');
  return (
    <>
      <PageHeader title={t('title')} />
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-body text-text">{t('error')}</p>
        <Button onClick={retry}>{t('retry')}</Button>
      </div>
    </>
  );
}
