import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { UploadIcon, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { JobCards } from '@/features/desk/components/JobCards.tsx';
import { MovingOnItsOwn } from '@/features/desk/components/MovingOnItsOwn.tsx';
import { needsYou } from '@/features/desk/domain/desk.ts';
import { loadDesk } from '@/features/desk/services/loadDesk.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { requireScreen } from '@/features/shell/services/request.ts';
import { screenMetadata } from '../Placeholder.tsx';
import { DeskActionCards } from './DeskActionCards.tsx';

export const generateMetadata = screenMetadata('desk');

// My desk in Simple mode (AIV-P1-266), from board S.1 (docs/01-design/artboards/SimpleDesk.dc.html): the greeting and
// the day, what needs the member today, and their jobs. Deviations from the board, each with its reason:
// - no "Concept: simple mode" chip: Simple mode is the desk now;
// - "Add CVs" opens the only open job's Add CVs page, or Jobs to choose one, as CVs are added to a job; it shows only to
//   admins and recruiters, and a desk with no open job leads with "Add a job" instead;
// - the monthly target (DeskTarget, AIV-P2-016) and "Jobs by pace" (AIV-P2-018) are not on the board and leave the
//   desk (the value dashboard keeps its metrics; the owner confirms in review); "Open inbox" is the triage card;
// - what waits on others has no board place: it sits under the action cards as "Moving on its own", collapsed.
// Each card's deviations are in its component's header.
export default async function DeskPage() {
  await requireScreen('desk');
  const [desk, t] = await Promise.all([loadDesk(), getTranslations(defaultLocale, defaultTimeZone)]);
  if (!desk) return null;
  const jobs = desk.jobs ?? [];
  const [only] = jobs;
  const addCvs = (jobs.length === 1 && only ? `/app/jobs/${only.jobId}/import` : '/app/jobs') as Route;
  return (
    <>
      <PageHeader
        title={t('desk.simple.greeting', { part: desk.part })}
        description={t('desk.simple.lead', { today: desk.today, count: needsYou(desk) })}
        actions={
          desk.canAddJob &&
          (jobs.length > 0 ? (
            <Link href={addCvs} className={buttonClassName('primary')}>
              <UploadIcon />
              {t('desk.simple.addCvs')}
            </Link>
          ) : (
            <Link href="/app/jobs/new" className={buttonClassName('primary')}>
              {t('desk.addJob')}
            </Link>
          ))
        }
      />
      <div className="flex flex-col gap-6">
        <DeskActionCards items={desk.you} clients={desk.clientsReceived} answered={desk.answered} />
        <MovingOnItsOwn items={desk.others} />
        {desk.jobs && <JobCards jobs={desk.jobs} />}
      </div>
    </>
  );
}
