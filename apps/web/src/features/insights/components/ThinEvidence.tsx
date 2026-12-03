import { useTranslations } from '@credalent/i18n/react';
import type { ReactNode } from 'react';
import { thinKey, type ThinRow } from '../domain/value.ts';

// AIV-P2-027: "Where evidence is thin" on the Main artboard (docs/01-design/artboards/Main.dc.html). Thin evidence is a
// gap to close, never a reason to reject (AGENTS.md 1.6). Deviations:
// - "Draft evidence request" opens the shared evidence request preview here, for the top-ranked candidates the
//   competency's real work does not back yet ("Not sent yet": nothing is sent until the recruiter confirms), where the
//   artboard links to a candidate's page; it is disabled when every one of them is already backed (none to ask);
// - with nothing thin it says so; with the metrics unreadable it says that instead of listing nothing.

function Segments({ backed, of }: { backed: number; of: number }) {
  return (
    <span aria-hidden="true" className="flex gap-0.5">
      {Array.from({ length: of }, (_, i) => (
        <i
          key={i}
          className={i < backed ? 'block h-3 w-2 rounded-[2px] bg-text' : 'block h-3 w-2 rounded-[2px] bg-border'}
        />
      ))}
    </span>
  );
}

export function ThinEvidence({
  rows,
  drafts,
}: {
  /** Null when the metrics could not be read. */
  rows: ThinRow[] | null;
  /**
   * Each row's "Draft evidence request" button and, once opened, its preview (the evidence requests feature's own), by
   * `thinKey`.
   */
  drafts: ReadonlyMap<string, ReactNode>;
}) {
  const t = useTranslations('value.thin');
  const tMetrics = useTranslations('value.supporting');
  return (
    <section
      id="thin-evidence"
      aria-labelledby="thin-title"
      className="min-w-0 flex-[7_1_520px] scroll-mt-4 rounded-card border border-border bg-surface shadow-1"
    >
      <div className="flex flex-col gap-0.5 px-5 pt-5 pb-3.5">
        <h2 id="thin-title" className="font-display text-section text-text">
          {t('title')}
        </h2>
        <p className="text-meta text-text-2">{t('lead')}</p>
      </div>
      {rows === null ? (
        <p role="alert" className="border-t border-border px-5 py-4 text-body text-text-2">
          {tMetrics('error')}
        </p>
      ) : rows.length === 0 ? (
        <p className="border-t border-border px-5 py-4 text-body text-text-2">{t('none')}</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li
              key={thinKey(row)}
              className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border px-5 py-4"
            >
              <div className="min-w-0 flex-[1_1_180px]">
                <div className="font-semibold">{row.name}</div>
                <div className="text-meta text-text-2">
                  {t('detail', { job: row.jobTitle, weight: row.weightPercent })}
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <Segments backed={row.backed} of={row.of} />
                <span className="font-medium tabular-nums">{t('backed', { backed: row.backed, of: row.of })}</span>
              </div>
              {drafts.get(thinKey(row))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
