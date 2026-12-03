import { ClientLinkGone, ClientPack } from '@/features/decision-pack/components/ClientPack.tsx';
import { loadClientShare } from '@/features/decision-pack/services/loadClientShare.ts';

// Public (AIV-P2-013): the link a recruiter shared with a client. The token in the path is the only credential; the
// page shows only that share's stored view, and a dead link shows nothing about whose it was.
export default async function ClientSharePage({ params }: PageProps<'/share/[token]'>) {
  const { token } = await params;
  const loaded = await loadClientShare(token);
  if (loaded.status !== 'open') return <ClientLinkGone status={loaded.status} />;
  return <ClientPack view={loaded.view} share={loaded.share} />;
}
