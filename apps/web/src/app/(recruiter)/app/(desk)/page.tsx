import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { buttonClassName } from '@credalent/ui';
import Link from 'next/link';
import { DeskAnswered } from '@/features/desk/components/DeskAnswered.tsx';
import { DeskClientDecisions } from '@/features/desk/components/DeskClientDecisions.tsx';
import { DeskTarget } from '@/features/desk/components/DeskTarget.tsx';
import { JobsByPace } from '@/features/desk/components/JobsByPace.tsx';
import { WaitingOnOthers } from '@/features/desk/components/WaitingOnOthers.tsx';
import { WaitingOnYou } from '@/features/desk/components/WaitingOnYou.tsx';
import { loadDesk } from '@/features/desk/services/loadDesk.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { mayOpen, requireScreen } from '@/features/shell/services/request.ts';
import { screenMetadata } from '../Placeholder.tsx';

export const generateMetadata = screenMetadata('desk');

// My desk (AIV-P2-016 to AIV-P2-018), from the Desk artboard: the dated summary, the monthly target, "Waiting on you"
// and "Waiting on others", and "Jobs by pace". Deviations from the artboard, each with its reason:
// - "Open inbox" is the primary button only once there are open jobs; a desk with none leads with "Add a job"
//   (AIV-P1-165 "A new recruiter's desk leads with Add a job"). Each shows only to the roles that may use it.
// - "Fastest moves today" is AIV-P2-019. Answered evidence requests (AIV-P1-042) and client decisions received
//   (AIV-P2-015) keep their own cards.
// - "Add a job" has no plus icon: @credalent/ui has none. Copy says "job", not "role" (copy rule in
//   packages/i18n/test/copy.test.ts).
// - The target and the pace table are for admins and recruiters: they count every job.
export default async function DeskPage() {
  await requireScreen('desk');
  const [desk, t, inbox] = await Promise.all([
    loadDesk(),
    getTranslations(defaultLocale, defaultTimeZone),
    mayOpen('inbox'),
  ]);
  if (!desk) return null;
  const leadsWithInbox = inbox && desk.summary.jobs > 0;
  return (
    <>
      <PageHeader
        title={t('shell.nav.desk')}
        description={t('desk.summary', desk.summary)}
        actions={
          <>
            {desk.canAddJob && (
              <Link href="/app/jobs/new" className={buttonClassName(leadsWithInbox ? 'secondary' : 'primary')}>
                {t('desk.addJob')}
              </Link>
            )}
            {inbox && (
              <Link href="/app/inbox" className={buttonClassName(leadsWithInbox ? 'primary' : 'secondary')}>
                {t('desk.openInbox')}
              </Link>
            )}
          </>
        }
      />
      <div className="flex flex-col gap-6">
        {desk.target && (
          <DeskTarget
            target={desk.target}
            today={desk.summary.today}
            settingsHref={desk.canSetTarget ? '/app/settings' : null}
          />
        )}
        {/* The Desk artboard's row of cards: side by side, wrapping on narrow screens. */}
        <div className="flex flex-wrap items-start gap-6">
          <div className="min-w-0 flex-[1_1_420px]">
            <WaitingOnYou items={desk.you} />
          </div>
          <div className="min-w-0 flex-[1_1_420px]">
            <WaitingOnOthers state={{ status: 'ready', items: desk.others }} />
          </div>
          {!!desk.clientsReceived.length && (
            <div className="min-w-0 flex-[1_1_420px]">
              <DeskClientDecisions items={desk.clientsReceived} />
            </div>
          )}
          {!!desk.answered?.length && (
            <div className="min-w-0 flex-[1_1_420px]">
              <DeskAnswered items={desk.answered} />
            </div>
          )}
        </div>
        {desk.pace && <JobsByPace rows={desk.pace} />}
      </div>
    </>
  );
}
