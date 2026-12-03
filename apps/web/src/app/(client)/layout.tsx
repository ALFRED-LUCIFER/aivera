import { defaultLocale, defaultTimeZone, getTranslations, intlConfig } from '@credalent/i18n';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RootIntl } from '@/features/shell/components/RootIntl.tsx';

// The client shortlist page (AIV-P2-013): never indexed, and its link (the token is in the path) is never sent on as a
// referrer.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return { title: t('clientPack.pageTitle'), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

// Only the strings the shortlist reads cross to the browser: a public page carries none of the product's other copy.
export default async function ClientLayout({ children }: { children: ReactNode }) {
  const { messages, ...intl } = await intlConfig(defaultLocale, defaultTimeZone);
  const { clientPack, decisionPack, branding, againstNeed, candidateProfile, evidence, ranking, score, money } =
    messages;
  return (
    <RootIntl
      {...intl}
      messages={{
        clientPack,
        decisionPack,
        branding,
        againstNeed,
        candidateProfile,
        evidence,
        ranking,
        score,
        money,
        suggestedQuestions: messages.suggestedQuestions,
      }}
    >
      {children}
    </RootIntl>
  );
}
