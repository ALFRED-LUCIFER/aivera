import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { EmptyStage } from '@/features/job-header/components/EmptyStage.tsx';
import { jobPageMetadata } from '../metadata.ts';

export const generateMetadata = jobPageMetadata('calibrate');

// The Calibrate stage (AIV-P1-100): reachable, and says why it is empty until AIV-P2-071 builds its page. The job layout has
// already refused a job this member cannot see.
export default async function CalibratePage() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return <EmptyStage message={t('jobHeader.empty.calibrate')} />;
}
