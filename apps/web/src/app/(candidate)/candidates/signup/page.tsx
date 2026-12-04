import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { offeredJobTypes } from '@credalent/jobs';
import type { Metadata, Route } from 'next';
import { redirect } from 'next/navigation';
import { PLUS_SIGN_UP_FLAG, signUpNext, signUpStep } from '@/features/candidate-account/domain/signup.ts';
import { startCandidateSignIn } from '@/features/candidate-sign-in/services/startCandidateSignIn.ts';
import { getCandidateAccounts, identityDisplayName } from '@/server/candidateAccounts';
import { getCandidateSessionUserId } from '@/server/candidateAuth';
import { candidateSite, enabledFlags } from '@/server/flags';
import { getCatalogue } from '@/server/jobs';
import { SignUpView } from './SignUpView.tsx';

export async function generateMetadata(): Promise<Metadata> {
  candidateSite();
  return { title: (await getTranslations(defaultLocale, defaultTimeZone))('candidate.signup.title') };
}

// Public when signed out (the sign-up panel); with a candidate session, the session user's own account only (AIV-P3-007).
export default async function CandidateSignUpPage({ searchParams }: PageProps<'/candidates/signup'>) {
  candidateSite();
  const next = signUpNext((await searchParams).next);
  const userId = await getCandidateSessionUserId();
  const accounts = getCandidateAccounts();
  const account = userId ? await accounts.withAccount(userId, (ctx) => accounts.getMyAccount(ctx)) : null;
  const step = signUpStep(userId, account);
  // A sanitised candidate path (signUpNext), which typed routes cannot see.
  if (step === 'done') redirect(next as Route);
  // Prefilled from the tenant's display name until the candidate chooses one.
  const fullName = account ? (account.fullName ?? (await identityDisplayName(account.id)) ?? '') : '';
  // The work types only for the profile form: the published catalogue's job types (ADR-013 point 15).
  const workTypes =
    step === 'profile'
      ? offeredJobTypes(await getCatalogue().getPublishedCatalogue()).map((j) => ({ value: j.key, label: j.label.en }))
      : [];
  return (
    <SignUpView
      step={step}
      startAction={startCandidateSignIn}
      next={next}
      workTypes={workTypes}
      plusEnabled={enabledFlags().has(PLUS_SIGN_UP_FLAG)}
      fullName={fullName}
    />
  );
}
