import { defaultLocale, defaultTimeZone, getTranslations, intlConfig } from '@credalent/i18n';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RootIntl } from '@/features/shell/components/RootIntl.tsx';

// The candidate upload portal (AIV-P1-041): never indexed, and its link (the token is in the path) is never sent on
// as a referrer.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return { title: t('portal.pageTitle'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

// Only the strings the portal reads cross to the browser: a public page carries none of the product's other copy.
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const { messages, ...intl } = await intlConfig(defaultLocale, defaultTimeZone);
  const { portal, files, shell, deleteData } = messages;
  return (
    <RootIntl {...intl} messages={{ portal, files, deleteData, shell: { wordmark: shell.wordmark } }}>
      {children}
    </RootIntl>
  );
}
