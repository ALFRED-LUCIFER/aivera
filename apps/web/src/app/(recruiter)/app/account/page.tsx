import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { loadConnectedApps } from '@/features/connected-apps/services/loadConnectedApps.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { requireScreen } from '@/features/shell/services/request.ts';
import { inActiveWorkspace } from '@/server/workspace';
import { ConnectedAppsClient } from './ConnectedAppsClient.tsx';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations(defaultLocale, defaultTimeZone))('shell.nav.account') };
}

// The member's own account page (AIV-P1-228): every role, each for their own connected apps only.
export default async function AccountPage() {
  await requireScreen('account');
  const result = await inActiveWorkspace(loadConnectedApps);
  if (!result) notFound();
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('shell.nav.account')} />
      <ConnectedAppsClient apps={result.value} />
    </>
  );
}
