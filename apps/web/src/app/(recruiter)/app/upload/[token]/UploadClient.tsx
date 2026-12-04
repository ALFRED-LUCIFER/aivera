'use client';

import { useTranslations } from '@credalent/i18n/react';
import { useState } from 'react';
import { UploadLink } from '@/features/add-applicants/components/UploadLink.tsx';
import { useUploadLinkController } from '@/features/add-applicants/hooks/useUploadLinkController.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

type Opened = { token: string; jobId: string | null; jobTitle: string | null };

export function UploadClient(props: Opened) {
  const t = useTranslations('uploadLink');
  // What the link opened on first load: the refresh after its batch reads it as used, and the page keeps the result.
  const [opened] = useState(props);
  const { upload, added } = useUploadLinkController(opened.jobId ?? '', opened.token);
  return (
    <>
      <PageHeader title={opened.jobTitle ? t('title', { title: opened.jobTitle }) : t('unavailableTitle')} />
      <UploadLink jobTitle={opened.jobTitle} added={added} upload={upload} />
    </>
  );
}
