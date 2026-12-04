import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { uploadLinkWorkspace } from '@credalent/intake';
import type { Metadata } from 'next';
import { getIntake } from '@/server/intake';
import { getJobs } from '@/server/jobs';
import { inActiveWorkspace } from '@/server/workspace';
import { UploadClient } from './UploadClient.tsx';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations(defaultLocale, defaultTimeZone))('uploadLink.metaTitle') };
}

/**
 * The CV upload link from ChatGPT or Claude (AIV-P1-231). Signed out, the proxy sends the member to sign in and back
 * here; opening it uses nothing. It opens only for the member it was issued to, in the workspace it was issued in (their
 * active one), unused and within 30 minutes; anything else reads as one "expired or not yours" state, so a page never
 * says whose link it was. The job is the link's stored one.
 */
export default async function UploadPage({ params }: PageProps<'/app/upload/[token]'>) {
  const { token } = await params;
  const opened = await inActiveWorkspace(async (ctx) => {
    if (ctx.workspaceId !== uploadLinkWorkspace(token)) return null;
    const jobId = await getIntake().openUploadLink(ctx, token);
    return jobId ? getJobs().getJob(ctx, jobId) : null;
  });
  const job = opened?.value ?? null;
  return <UploadClient token={token} jobId={job?.id ?? null} jobTitle={job?.title ?? null} />;
}
