import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { Card } from '@credalent/ui';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// While the connected apps are read (AIV-P1-228): the section's placeholder, announced.
export default async function AccountLoading() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('shell.nav.account')} />
      <Card
        className="max-w-3xl"
        level={2}
        title={t('connectedApps.title')}
        loading
        loadingLabel={t('connectedApps.loading')}
      />
    </>
  );
}
