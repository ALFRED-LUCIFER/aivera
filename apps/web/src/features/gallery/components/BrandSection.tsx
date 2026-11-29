'use client';

import { useTranslations } from '@credalent/i18n/react';
import { BrandStrip, BrandTile } from '@credalent/ui';
import { ACCENTS } from '@/features/branding/domain/branding.ts';
import { sample } from '../domain/sample.ts';
import { Section, State } from './Section.tsx';

/** A workspace's logo tile and accent strip (AIV-P2-077, ADR-016): each accent, and a stored logo. */
export function BrandSection() {
  const t = useTranslations('branding');
  const { workspace, initials } = sample.brand;
  const label = t('logo.alt', { name: workspace });
  return (
    <Section id="brand" title={sample.sections.brand}>
      <State title={sample.brand.accents}>
        <div className="flex flex-wrap gap-4">
          {ACCENTS.map((accent) => (
            <div
              key={accent}
              className="flex w-40 flex-col overflow-hidden rounded-card border border-border bg-surface"
            >
              <BrandStrip accent={accent} />
              <div className="flex items-center gap-3 p-3">
                <BrandTile label={label} initials={initials} accent={accent} />
                <span className="text-meta text-text">{t(`accents.${accent}`)}</span>
              </div>
            </div>
          ))}
        </div>
      </State>
      <State title={sample.brand.band}>
        <div className="flex flex-col gap-2">
          {ACCENTS.map((accent) => (
            <BrandStrip key={accent} accent={accent}>
              <p className="px-4 py-3 text-body font-semibold">{workspace}</p>
            </BrandStrip>
          ))}
        </div>
      </State>
      <State title={sample.brand.logo}>
        <BrandTile label={label} initials={initials} logoSrc="/brand/credalent-mark.png" accent="teal" />
      </State>
    </Section>
  );
}
