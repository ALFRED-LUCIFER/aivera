import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { buttonClassName } from '@credalent/ui';
import Link from 'next/link';
import { loadFollowUpPolicy } from '@/features/evidence-requests/services/loadFollowUpPolicy.ts';
import { hiresOf } from '@/features/insights/domain/value.ts';
import { loadValue } from '@/features/insights/services/loadValue.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { requireScreen } from '@/features/shell/services/request.ts';
import { outboundOn } from '@/server/notifications';
import { screenMetadata } from '../Placeholder.tsx';
import { ValueClient } from './ValueClient.tsx';

export const generateMetadata = screenMetadata('value');

// The value dashboard (AIV-P2-025 to 027; the Main artboard, docs/01-design/artboards/Main.dc.html), admins and
// recruiters only (`requireScreen` in layout.tsx, and insights' own `insights.view`). Deviation: the title is the sidebar's "Value
// dashboard", not the artboard's "Overview" (one name per thing, DESIGN.md). Error state: error.tsx beside this page;
// loading state: loading.tsx (the screen check is in layout.tsx, so the 404 status holds). A failed metrics read shows in the table.
export default async function ValuePage() {
  await requireScreen('value'); // also in layout.tsx, where it runs before loading.tsx streams; cached per request
  const now = new Date();
  const [data, t] = await Promise.all([loadValue(now), getTranslations(defaultLocale, defaultTimeZone)]);
  // No workspace: the recruiter layout shows the create-workspace page instead.
  if (!data) return null;
  const { headline, metrics } = data;
  return (
    <>
      <PageHeader
        title={t('shell.nav.value')}
        description={t('value.headline', {
          activeJobs: headline.activeJobs,
          approved: headline.approved,
          hires: metrics.status === 'ready' ? hiresOf(metrics.northStar) : 0,
          date: headline.asOf,
        })}
        actions={
          <>
            <Link href="/app/candidates" className={buttonClassName('secondary')}>
              {t('value.seeRanked')}
            </Link>
            <Link href="/app/jobs/new" className={buttonClassName('primary')}>
              {t('value.addJob')}
            </Link>
          </>
        }
      />
      <ValueClient data={data} canSendEvidence={outboundOn()} followUpPolicy={await loadFollowUpPolicy()} />
    </>
  );
}
