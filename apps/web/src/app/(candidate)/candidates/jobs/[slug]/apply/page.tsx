import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { SLUG } from '@credalent/jobs';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getApplyReads } from '@/server/apply';
import { getCandidateAccounts, identityDisplayName, identityEmail } from '@/server/candidateAccounts';
import { getCandidateSessionUserId } from '@/server/candidateAuth';
import { candidateSite } from '@/server/flags';
import { ApplyView } from './ApplyView.tsx';

type Props = PageProps<'/candidates/jobs/[slug]/apply'>;

// One read per request, shared by the title and the page. An open job only: a job taken down, or a slug no job had,
// renders the job's not-found.tsx ("This job is no longer open") with a 404.
const target = cache(async (slug: string) =>
  // Slugs are at most 100 characters (the job page's own bound), so a longer one is no job: skip the read.
  slug.length <= 100 && SLUG.test(slug) ? getApplyReads().findApplyTarget(slug) : null,
);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  candidateSite();
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  const found = await target((await params).slug);
  return { title: found ? t('candidate.apply.pageTitle', { title: found.title }) : t('candidate.job.closedTitle') };
}

// Public: guests apply. A signed-in candidate's own name, email and location are filled in from their account, which is
// always the session user's (AIV-P3-008). The workspace, job and weights never leave the server: the page passes on
// the title and the two competencies to ask for.
export default async function ApplyPage({ params }: Props) {
  candidateSite();
  const slug = (await params).slug;
  const found = await target(slug);
  if (!found) notFound();
  const userId = await getCandidateSessionUserId();
  const accounts = getCandidateAccounts();
  const account = userId ? await accounts.withAccount(userId, (ctx) => accounts.getMyAccount(ctx)) : null;
  const prefill = {
    fullName: userId ? (account?.fullName ?? (await identityDisplayName(userId)) ?? '') : '',
    email: userId ? ((await identityEmail(userId)) ?? '') : '',
    location: account?.location ?? '',
  };
  return (
    <ApplyView
      title={found.title}
      slug={slug}
      competencies={found.competencies}
      competencyCount={found.competencyCount}
      signedIn={userId !== null}
      prefill={prefill}
    />
  );
}
