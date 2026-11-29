'use client';

import type { Branding } from '@credalent/workspaces';
import { BrandingSection } from '@/features/branding/components/BrandingSection.tsx';
import { useBrandingController } from '@/features/branding/hooks/useBrandingController.ts';

export function BrandingClient({ branding, canEdit }: { branding: Branding; canEdit: boolean }) {
  return <BrandingSection view={useBrandingController(branding)} canEdit={canEdit} />;
}
