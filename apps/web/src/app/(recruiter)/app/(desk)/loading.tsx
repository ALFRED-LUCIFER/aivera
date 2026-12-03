import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { Skeleton } from '@credalent/ui';
import { WaitingOnOthers } from '@/features/desk/components/WaitingOnOthers.tsx';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// Skeleton rows while the desk loads, never zeros (AIV-P2-016 "Loading and error states").
export default async function DeskLoading() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('shell.nav.desk')} description={<Skeleton className="h-5 w-96 max-w-full" />} />
      <WaitingOnOthers state={{ status: 'loading' }} />
    </>
  );
}
