'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button } from '@credalent/ui';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// The connected apps could not be read (AIV-P1-228). The error itself is not shown or logged here: its message may
// carry data; the server log has it by digest.
export default function AccountError({ retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations();
  return (
    <>
      <PageHeader title={t('shell.nav.account')} />
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-body text-text">{t('connectedApps.loadFailed')}</p>
        <Button onClick={retry}>{t('connectedApps.retry')}</Button>
      </div>
    </>
  );
}
