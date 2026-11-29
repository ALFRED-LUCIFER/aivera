import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { loadScorecard } from '@/features/scorecard/services/loadScorecard.ts';
import { requireScreen } from '@/features/shell/services/request.ts';
import { LiveClient } from './LiveClient.tsx';

// The title names the page, never the person: it reaches the browser's history (AGENTS.md 1.2).
export const generateMetadata = async (): Promise<Metadata> => ({
  title: (await getTranslations(defaultLocale, defaultTimeZone))('scorecard.live.pageTitle'),
});

// The live interview page (AIV-P1-196), at /app/interviews/[interviewId]/live: the scorecard laid out for use during
// the call. loadScorecard decides who may open it, as for the scorecard page: 404 for an interview of another
// workspace, of a job the member is not granted or, for an interviewer, not their own. It calls no model.
export default async function LiveInterviewPage({ params }: PageProps<'/app/interviews/[interviewId]/live'>) {
  await requireScreen('interviews');
  const { interviewId } = await params;
  const scorecard = await loadScorecard(interviewId);
  if (!scorecard) return null;
  if (scorecard === 'notFound') notFound();
  return <LiveClient key={interviewId} data={scorecard} />;
}
