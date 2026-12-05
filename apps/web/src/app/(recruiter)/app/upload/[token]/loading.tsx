import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { Card } from '@credalent/ui';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

// While the CV upload link is read (AIV-P1-231): the card's placeholder, announced.
export default async function UploadLoading() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('uploadLink.metaTitle')} />
      <Card
        className="max-w-sm"
        level={2}
        title={t('import.upload.title')}
        loading
        loadingLabel={t('uploadLink.loading')}
      />
    </>
  );
}
