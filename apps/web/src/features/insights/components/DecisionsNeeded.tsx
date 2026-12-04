import { useTranslations } from '@credalent/i18n/react';
import type { Route } from 'next';
import Link from 'next/link';
import type { DecisionItem } from '../domain/value.ts';

// AIV-P2-027: "Needs a human decision" on the Main artboard (docs/01-design/artboards/Main.dc.html). Deviations:
// - the rubric row links to the job's scoring guide ("Open the rubric"), where it is approved, not to "See jobs";
// - a scorecard row names an applicant not yet named from a CV "An applicant", and leaves out the time when the
//   interview has none (the pilot records results without scheduling);
// - a scheduled time reads as a date and time ("Interview 17 Nov 14:00"), not "today at 14:00", in the viewer's time zone;
// - the seeded demo also lists "Approve the rubric" for each open industry job still drafting (6 rubric rows with the
//   designer's), where the artboard shows one: the list is every open decision, not three examples;
// - with nothing waiting it says so, which the artboard does not draw.

const linkClass = 'self-start font-medium underline-offset-2 hover:underline';

function PackIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4V2.5h6V4M9 12l2 2 4-4" />
    </svg>
  );
}

function ScorecardIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12h5" />
    </svg>
  );
}

function RubricIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 13h6M9 17h4" />
    </svg>
  );
}

function Item({ item }: { item: DecisionItem }) {
  const t = useTranslations('value.decisions');
  // The paths are built from opaque ids, which typed routes cannot check.
  const [icon, title, detail, href, action] =
    item.kind === 'pack'
      ? [
          <PackIcon key="i" />,
          t('pack'),
          t('packDetail', { job: item.job, count: item.members }),
          `/app/jobs/${item.jobId}/packs/${item.packId}`,
          t('openPack'),
        ]
      : item.kind === 'scorecard'
        ? [
            <ScorecardIcon key="i" />,
            t('scorecard', { round: item.round }),
            t('scorecardDetail', {
              candidate: item.candidate ?? t('anApplicant'),
              job: item.job,
              hasTime: String(item.at !== null),
              at: item.at ?? new Date(0),
            }),
            `/app/interviews/${item.interviewId}`,
            t('openScorecard'),
          ]
        : [
            <RubricIcon key="i" />,
            t('rubric'),
            t('rubricDetail', { job: item.job, count: item.competencies }),
            `/app/jobs/${item.jobId}/rubric`,
            t('openRubric'),
          ];
  return (
    <li className="flex gap-3.5 border-t border-border px-5 py-4">
      <span className="flex size-8 flex-none items-center justify-center rounded-control bg-surface-subtle text-text-2">
        {icon}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-semibold">{title}</span>
        <span className="text-meta text-text-2">{detail}</span>
        <Link href={href as Route} className={linkClass}>
          {action}
        </Link>
      </div>
    </li>
  );
}

export function DecisionsNeeded({ items }: { items: DecisionItem[] }) {
  const t = useTranslations('value.decisions');
  return (
    <section
      aria-labelledby="decisions-title"
      className="min-w-0 flex-[5_1_360px] rounded-card border border-border bg-surface shadow-1"
    >
      <div className="flex flex-col gap-0.5 px-5 pt-5 pb-3.5">
        <h2 id="decisions-title" className="font-display text-section text-text">
          {t('title')}
        </h2>
        <p className="text-meta text-text-2">{t('lead')}</p>
      </div>
      {items.length === 0 ? (
        <p className="border-t border-border px-5 py-4 text-body text-text-2">{t('none')}</p>
      ) : (
        <ul>
          {items.map((item) => (
            <Item
              key={item.kind === 'scorecard' ? item.interviewId : item.kind === 'pack' ? item.packId : item.jobId}
              item={item}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
