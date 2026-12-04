import { OAuthError } from '@credalent/identity';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata, Route } from 'next';
import { notFound, redirect } from 'next/navigation';
import { ConsentForm } from '@/features/oauth-consent/components/ConsentForm.tsx';
import { decideConsent } from '@/features/oauth-consent/services/decideConsent.ts';
import { AuthPage, inkMark } from '@/features/sign-in/components/AuthPage.tsx';
import { signInPath } from '@/features/sign-in/domain/signIn.ts';
import { getSessionUserId } from '@/server/auth';
import { checkAuthorize, oauthServer } from '@/server/oauth';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return { title: `${t('oauthConsent.pageTitle')} · ${t('app.title')}` };
}

// The consent step of Credalent's authorization server (AIV-P1-224): the authorize request is checked again here,
// the person signs in through Entra External ID first when there is no session, then allows or declines.
export default async function ConsentPage({ searchParams }: PageProps<'/oauth/consent'>) {
  const server = oauthServer();
  if (!server) notFound();
  const params = Object.fromEntries(
    Object.entries(await searchParams).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
  let request;
  try {
    request = await checkAuthorize(params, server);
  } catch (error) {
    if (error instanceof OAuthError) notFound();
    throw error;
  }
  if (!(await getSessionUserId())) redirect(signInPath('/oauth/consent', `?${new URLSearchParams(params)}`) as Route);
  const { clientName: client, ...checked } = request;
  const fields = Object.fromEntries(Object.entries(checked).filter((e): e is [string, string] => e[1] !== undefined));
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <AuthPage
      wordmark={t('shell.wordmark')}
      headline={t.rich('signIn.headline', { mark: inkMark })}
      points={[t('signIn.points.cites'), t('signIn.points.claims'), t('signIn.points.people')]}
      title={t('oauthConsent.title', { client })}
      lead={t('oauthConsent.lead', { client })}
    >
      <ConsentForm
        fields={fields}
        action={decideConsent}
        labels={{
          canTitle: t('oauthConsent.canTitle', { client }),
          can: [t('oauthConsent.can.read'), t('oauthConsent.can.act')],
          cannotTitle: t('oauthConsent.cannotTitle', { client }),
          cannot: [t('oauthConsent.cannot.private'), t('oauthConsent.cannot.decide')],
          region: t('oauthConsent.region', { client }),
          allow: t('oauthConsent.allow'),
          cancel: t('oauthConsent.cancel'),
        }}
      />
    </AuthPage>
  );
}
