import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { EmptyStage } from '@/features/job-header/components/EmptyStage.tsx';
import { jobPageMetadata } from '../metadata.ts';

export const generateMetadata = jobPageMetadata('evidence');

// The Evidence stage (AIV-P1-100): reachable, and says why it is empty until AIV-P1-105 builds its page. The job layout has
// already refused a job this member cannot see.
export default async function EvidencePage() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return <EmptyStage message={t('jobHeader.empty.evidence')} />;
}
