'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button } from '@credalent/ui';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// The CV upload link could not be read (AIV-P1-231). The error itself is not shown or logged here: its message may
// carry data; the server log has it by digest.
export default function UploadError({ retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('uploadLink');
  return (
    <>
      <PageHeader title={t('metaTitle')} />
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-body text-text">{t('loadFailed')}</p>
        <Button onClick={retry}>{t('retry')}</Button>
      </div>
    </>
  );
}
