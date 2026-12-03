import { useTranslations } from '@credalent/i18n/react';
import { ValueBasis } from '@credalent/ui';

/** "How values are labelled" on the Main artboard (AIV-P2-025): each value-basis marker and what it means. */
export function ValueLegend() {
  const t = useTranslations('value.legend');
  const tBasis = useTranslations('insights.basis');
  return (
    <div className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-card border border-border bg-surface px-4 py-2.5">
      <span className="text-meta font-semibold text-text-2">{t('title')}</span>
      {(['observed', 'baseline', 'projection'] as const).map((basis) => (
        <span key={basis} className="flex items-center gap-2">
          <ValueBasis basis={basis} label={tBasis(basis)} />
          <span className="text-meta text-text-2">{t(basis)}</span>
        </span>
      ))}
    </div>
  );
}
