import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { PacksList } from '@/features/decision-pack/components/PacksList.tsx';
import { loadPacksList } from '@/features/decision-pack/services/loadPacksList.ts';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';
import { requireScreen } from '@/features/shell/services/request.ts';
import { screenMetadata } from '../Placeholder.tsx';

export const generateMetadata = screenMetadata('packs');

// Decision packs across jobs (AIV-P1-219). Loading and error states: loading.tsx and error.tsx beside this page. A
// recruiter section: requireScreen (in layout.tsx too, so the 404 status comes before loading.tsx streams) answers 404
// to a hiring owner or interviewer, and the decisions contract authorises each job again (`pack.view`).
// shortcut: no filter, search or paging (a pilot workspace has a handful of packs); add them past a few dozen.
export default async function PacksPage() {
  await requireScreen('packs');
  const [t, rows] = await Promise.all([getTranslations(defaultLocale, defaultTimeZone), loadPacksList()]);
  // No workspace: the recruiter layout shows the create-workspace page instead.
  if (!rows) return null;
  return (
    <>
      <PageHeader title={t('shell.nav.packs')} />
      <PacksList view={{ status: 'ready', rows }} />
    </>
  );
}
