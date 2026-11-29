'use client';
// AIV-P2-077: the workspace's branding above the decision pack (owner, 29 Nov 2026: the hiring owner sees the recruiter's
// branding on what is sent to them). ELayout's branded header: the accent strip, the logo tile, the workspace name and
// "Powered by Credalent" in small type. No artboard draws the pack page with it, so it is the ELayout header in a card.

import { useTranslations } from '@credalent/i18n/react';
import { BrandStrip, BrandTile } from '@credalent/ui';
import { initials } from '@/features/shell/domain/shell.ts';
import type { BrandingView } from '../domain/branding.ts';

export function BrandBar({ branding }: { branding: BrandingView }) {
  const t = useTranslations('branding');
  return (
    <div className="overflow-hidden rounded-card border border-border bg-surface print:hidden">
      <BrandStrip accent={branding.accent} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <BrandTile
          size="sm"
          label={t('logo.alt', { name: branding.name })}
          initials={initials(branding.name)}
          logoSrc={branding.logoSrc}
          accent={branding.accent}
        />
        <span className="text-card font-bold text-text">{branding.name}</span>
        <span className="ms-auto text-meta text-text-2">{t('poweredBy')}</span>
      </div>
    </div>
  );
}
