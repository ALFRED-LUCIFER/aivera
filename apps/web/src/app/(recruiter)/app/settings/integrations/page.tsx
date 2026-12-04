import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { ForbiddenError } from '@credalent/workspaces';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { requireScreen } from '@/features/shell/services/request.ts';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import { IntegrationsClient } from './IntegrationsClient.tsx';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations(defaultLocale, defaultTimeZone))('integrations.title') };
}

// Settings > Integrations (AIV-P1-227): every member who can open Settings reads whether ChatGPT and Claude are on;
// only an admin turns them on or off, and the server action and the module check again.
export default async function IntegrationsPage() {
  await requireScreen('settings');
  const result = await inActiveWorkspace(async (ctx) => ({
    connectorEnabled: (await getWorkspaces().getSettings(ctx)).connectorEnabled,
    workspace: (await getWorkspaces().getWorkspace(ctx))?.name ?? '',
    canEdit: await getWorkspaces()
      .authorize(ctx, 'workspace.settings')
      .then(
        () => true,
        (error: unknown) => {
          if (error instanceof ForbiddenError) return false;
          throw error;
        },
      ),
  }));
  if (!result) notFound();
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader
        breadcrumb={
          <nav aria-label={t('clients.breadcrumb')} className="text-meta text-text-2">
            <Link href="/app/settings" className="underline underline-offset-2 hover:text-text">
              {t('shell.nav.settings')}
            </Link>
          </nav>
        }
        title={t('integrations.title')}
      />
      <IntegrationsClient {...result.value} />
    </>
  );
}
