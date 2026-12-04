import type { ReactNode } from 'react';
import { requireScreen } from '@/features/shell/services/request.ts';

// The screen check sits in the layout, above loading.tsx's Suspense boundary, so a role without the screen still gets
// a 404 status before anything streams (as the value dashboard's layout does).
export default async function PacksLayout({ children }: { children: ReactNode }) {
  await requireScreen('packs');
  return children;
}
