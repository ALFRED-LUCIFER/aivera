import { OAuthError } from '@credalent/identity';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata, Route } from 'next';
import { notFound, redirect } from 'next/navigation';
import { ConsentForm } from '@/features/oauth-consent/components/ConsentForm.tsx';
import { decideConsent } from '@/features/oauth-consent/services/decideConsent.ts';
import { switchConsentAccount } from '@/features/oauth-consent/services/switchConsentAccount.ts';
import { AuthPage, inkMark } from '@/features/sign-in/components/AuthPage.tsx';
import { signInPath } from '@/features/sign-in/domain/signIn.ts';
import { getIdentity, getSessionUserId } from '@/server/auth';
import { checkAuthorize, oauthServer } from '@/server/oauth';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return { title: `${t('oauthConsent.pageTitle')} · ${t('app.title')}` };
}

// The consent step of Credalent's authorization server (AIV-P1-224): the authorize request is checked again here,
// the person signs in through Entra External ID first when there is no session, sees which account is signed in (or
// uses another), then allows or declines.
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
  const userId = await getSessionUserId();
  if (!userId) redirect(signInPath('/oauth/consent', `?${new URLSearchParams(params)}`) as Route);
  // The person's own email, on their own page, never in a URL: it names the account the client will act as.
  const user = await getIdentity().getUser(userId);
  if (!user) redirect(signInPath('/oauth/consent', `?${new URLSearchParams(params)}`) as Route);
  const { clientName, ...checked } = request;
  const fields = Object.fromEntries(Object.entries(checked).filter((e): e is [string, string] => e[1] !== undefined));
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  // A loopback callback proves only that the code returns to this computer, not which app listens there (AIV-P1-254).
  const client = clientName ?? t('oauthConsent.localClient');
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
        switchAccount={switchConsentAccount}
        labels={{
          signedInAs: t('oauthConsent.signedInAs', { email: user.email }),
          useAnother: t('oauthConsent.useAnother'),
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
