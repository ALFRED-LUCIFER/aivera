import type { ReactNode } from 'react';
import { requireScreen } from '@/features/shell/services/request.ts';

// The screen check sits in the layout, above loading.tsx's Suspense boundary, so a role without the screen still gets
// a 404 status before anything streams (as the job layout does).
export default async function ValueLayout({ children }: { children: ReactNode }) {
  await requireScreen('value');
  return children;
}
