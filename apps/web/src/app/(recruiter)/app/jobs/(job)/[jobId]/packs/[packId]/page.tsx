import { notFound } from 'next/navigation';
import { BrandBar, loadBranding } from '@/features/branding';
import { loadClientLinks } from '@/features/decision-pack/services/loadClientShare.ts';
import { loadPack } from '@/features/decision-pack/services/loadPack.ts';
import { jobPageMetadata } from '../../metadata.ts';
import { PackClient } from './PackClient.tsx';

export const generateMetadata = jobPageMetadata('pack');

// A decision pack built from the ranking (AIV-P2-010), where a recruiter records its decisions (AIV-P2-012, AIV-P1-217).
// Loading and error states: loading.tsx and error.tsx beside this page. The decisions module checks the member's job
// scope itself.
export default async function PackPage({ params }: PageProps<'/app/jobs/[jobId]/packs/[packId]'>) {
  const { jobId, packId } = await params;
  const [pack, branding, links] = await Promise.all([
    loadPack(jobId, packId),
    loadBranding(),
    loadClientLinks(jobId, packId),
  ]);
  // No workspace: the recruiter layout shows the create-workspace page instead.
  if (!pack || !branding) return null;
  if (pack === 'notFound') notFound();
  // AIV-P2-077: the workspace's branding heads the pack, as the hiring owner sees it.
  return (
    <div className="flex flex-col gap-4 self-stretch">
      <BrandBar branding={branding} />
      <PackClient pack={pack} links={links} />
    </div>
  );
}
