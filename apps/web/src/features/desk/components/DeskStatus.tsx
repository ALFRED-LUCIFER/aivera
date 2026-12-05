'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Skeleton } from '@credalent/ui';

/**
 * My desk while it loads (skeleton cards, never zeros) or after its read failed ("Try again"). The error itself is not
 * shown or logged here: its message may carry candidate data; the server log has it by digest (AGENTS.md 1.2).
 */
export function DeskStatus({ state }: { state: { status: 'loading' } | { status: 'error'; onRetry: () => void } }) {
  const t = useTranslations('desk');
  return state.status === 'loading' ? (
    <output aria-busy="true" className="flex flex-wrap gap-4">
      <span className="sr-only">{t('loading')}</span>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-40 flex-[1_1_260px]" />
      ))}
    </output>
  ) : (
    <div role="alert" className="flex flex-col items-start gap-3">
      <p>{t('error')}</p>
      <Button onClick={state.onRetry}>{t('retry')}</Button>
    </div>
  );
}
