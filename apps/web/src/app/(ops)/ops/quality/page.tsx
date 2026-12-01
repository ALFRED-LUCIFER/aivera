import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata } from 'next';
import { QualityReport } from '@/features/ops/components/QualityReport.tsx';
import { qualityView } from '@/features/ops/domain/quality.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { platformOperator, qualityReads } from '@/server/operator';

export async function generateMetadata(): Promise<Metadata> {
  await platformOperator();
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return { title: t('ops.quality.title') };
}

// Scoring quality (AIV-P1-127, ADR-012): AI feedback and interview outcomes counted per workspace and summed, counts and
// rates only. Loading and error: loading.tsx and error.tsx beside this page.
export default async function QualityPage() {
  await platformOperator();
  const [t, all] = await Promise.all([getTranslations(defaultLocale, defaultTimeZone), qualityReads()]);
  return (
    <>
      <PageHeader title={t('ops.quality.title')} description={t('ops.quality.description')} />
      <QualityReport view={qualityView(all)} />
    </>
  );
}
