'use client';

import { useTranslations } from '@credalent/i18n/react';
import { UploadLinkFailed } from '@/features/import/components/UploadLink.tsx';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// The CV upload link could not be read (AIV-P1-231); the server log has the error by digest.
export default function UploadError({ retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('uploadLink');
  return (
    <>
      <PageHeader title={t('metaTitle')} />
      <UploadLinkFailed onRetry={retry} />
    </>
  );
}
