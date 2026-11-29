import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { loadRoundPlan } from '@/features/round-plan/services/loadRoundPlan.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { requireScreen } from '@/features/shell/services/request.ts';
import { RoundPlanClient } from './RoundPlanClient.tsx';

export const generateMetadata = async (): Promise<Metadata> => ({
  title: (await getTranslations(defaultLocale, defaultTimeZone))('roundPlan.pageTitle'),
});

// The workspace's default interview rounds (AIV-P2-096), where every job's plan starts. Admins only: the interviews
// module refuses anyone else (`workspace.settings`), which shows the 403 page. Deviation: no artboard draws it.
export default async function RoundsSettingsPage() {
  await requireScreen('settings');
  const data = await loadRoundPlan(null);
  if (!data) notFound();
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('roundPlan.pageTitle')} />
      <RoundPlanClient {...data} />
    </>
  );
}
