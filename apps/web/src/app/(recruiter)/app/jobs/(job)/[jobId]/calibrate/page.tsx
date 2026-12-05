import { CalibrateBlocked } from '@/features/job-header/components/CalibrateBlocked.tsx';
import { jobPageMetadata } from '../metadata.ts';

export const generateMetadata = jobPageMetadata('calibrate');

// The Calibrate stage (AIV-P1-100): reachable, blocked until AIV-P2-071 builds its page, and pointing on to Interviews
// (AIV-P1-279). The job layout has already refused a job this member cannot see.
export default async function CalibratePage({ params }: PageProps<'/app/jobs/[jobId]/calibrate'>) {
  return <CalibrateBlocked jobId={(await params).jobId} />;
}
