import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { SupportingMetrics } from '@/features/insights/components/SupportingMetrics.tsx';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

export default async function ValueLoading() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('shell.nav.value')} />
      <SupportingMetrics view={{ status: 'loading' }} />
    </>
  );
}
