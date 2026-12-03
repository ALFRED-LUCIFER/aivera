import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { Card } from '@credalent/ui';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

export default async function ValueLoading() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('shell.nav.value')} />
      <Card loading loadingLabel={t('value.loading')} />
    </>
  );
}
