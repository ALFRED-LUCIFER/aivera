import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { PacksList } from '@/features/decision-pack/components/PacksList.tsx';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

export default async function PacksLoading() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('shell.nav.packs')} />
      <PacksList view={{ status: 'loading' }} />
    </>
  );
}
