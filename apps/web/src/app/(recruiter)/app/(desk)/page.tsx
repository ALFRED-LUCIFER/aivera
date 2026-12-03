import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { buttonClassName } from '@credalent/ui';
import Link from 'next/link';
import { DeskAnswered } from '@/features/desk/components/DeskAnswered.tsx';
import { DeskApprovals } from '@/features/desk/components/DeskApprovals.tsx';
import { DeskClientDecisions } from '@/features/desk/components/DeskClientDecisions.tsx';
import { DeskToApprove } from '@/features/desk/components/DeskToApprove.tsx';
import { loadDesk } from '@/features/desk/services/loadDesk.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { requireScreen } from '@/features/shell/services/request.ts';
import { screenMetadata } from '../Placeholder.tsx';

export const generateMetadata = screenMetadata('desk');

// shortcut: My desk shows only rubrics to approve, answered evidence requests, rubric approvals and client shortlist
// links (AIV-P1-084, AIV-P1-042, AIV-P1-014, AIV-P2-015); its queues, pace table and targets come with AIV-P2-017. Deviation from the Desk artboard:
// "Add a job" is the header's only button, the page's one primary (AIV-P1-165); "Open inbox" comes with the desk's
// queues (AIV-P2-017); the Inbox is in the sidebar (AIV-P1-021).
export default async function DeskPage() {
  await requireScreen('desk');
  const [desk, t] = await Promise.all([loadDesk(), getTranslations(defaultLocale, defaultTimeZone)]);
  return (
    <>
      <PageHeader
        title={t('shell.nav.desk')}
        actions={
          // Admins and recruiters only (`job.create`), the roles `toApprove` is loaded for; the server refuses the rest.
          desk?.toApprove && (
            <Link href="/app/jobs/new" className={buttonClassName('primary')}>
              {t('desk.addJob')}
            </Link>
          )
        }
      />
      {/* The Desk artboard's row of cards: side by side, wrapping on narrow screens. */}
      <div className="flex flex-wrap items-start gap-6">
        {desk?.toApprove && (
          <div className="min-w-0 flex-[1_1_420px]">
            <DeskToApprove items={desk.toApprove} />
          </div>
        )}
        {!!desk?.clients.received.length && (
          <div className="min-w-0 flex-[1_1_420px]">
            <DeskClientDecisions items={desk.clients.received} />
          </div>
        )}
        {!!desk?.answered?.length && (
          <div className="min-w-0 flex-[1_1_420px]">
            <DeskAnswered items={desk.answered} />
          </div>
        )}
        <div className="min-w-0 flex-[1_1_420px]">
          <DeskApprovals
            state={{ status: 'ready', items: desk?.approvals ?? [] }}
            clientsWaiting={desk?.clients.waiting ?? []}
          />
        </div>
      </div>
    </>
  );
}
