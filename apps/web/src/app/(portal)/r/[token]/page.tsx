import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { PortalGone } from '@/features/evidence-portal/components/PortalPage.tsx';
import { loadPortal } from '@/features/evidence-portal/services/loadPortal.ts';
import { Portal, Sent } from './Portal.tsx';

// Public (AIV-P1-041): the link from an evidence request email. The token in the path is the only credential; the page
// shows only that request's items, and a dead link shows nothing about whose it was. A link already answered offers only
// "Delete what I sent" (AIV-P1-042) until it expires.
export default async function PortalRoute({ params }: PageProps<'/r/[token]'>) {
  const { token } = await params;
  const loaded = await loadPortal(token);
  if (loaded.status !== 'open')
    return <PortalGone message={(await getTranslations(defaultLocale, defaultTimeZone))(`portal.${loaded.status}`)} />;
  return loaded.page.answered ? <Sent token={token} page={loaded.page} /> : <Portal token={token} page={loaded.page} />;
}
