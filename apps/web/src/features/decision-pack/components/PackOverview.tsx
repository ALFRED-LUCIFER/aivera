'use client';

import { useFormatter, useTranslations } from '@credalent/i18n/react';
import { Card, NeedLevelBar, StatTile, Tooltip, ValueBasis } from '@credalent/ui';
import type { NeedRow } from '@/features/evidence-profile/domain/needs.ts';
import { metCompetencies, overviewLine } from '../domain/overview.ts';
import type { PackPreview } from '../domain/pack.ts';

// AIV-P1-175: the top of the hiring owner's shortlist, from the owner's redesign of the ClientPack artboard (29 Nov
// 2026; the canvas does not draw it yet, so the spec is AIV-P1-175 and AIV-P1-176): the title block, "Recruiter's
// note", four tiles and "Side by side, competency by competency", then the line under the table.
// Deviations, each for a rule or the shared components:
// - the note's start rule is ink, not the workspace accent: ADR-016 keeps the accent on the tile and the header band;
// - the tiles are the shared StatTile (16 px padding, 20 px figure); "How this shortlist was formed" is a Card in the
//   same frame, as StatTile has no list. Every tile carries its value-basis marker (AGENTS.md 1.7);
// - the numbers of every bar are visible text ("1 / 3"), and the sentence opens on hover, focus and tap and is the
//   bar's accessible name: the design's hover-only detail would hide them from keyboard, touch and screen readers;
// - the table scrolls inside its own frame when it is wider than the page (many members, 200% zoom); at phone width
//   (AIV-P1-176) it becomes one block per competency, each member's name beside their "proven / if claims hold".
// shortcut: Radix closes a tooltip when its trigger's frame scrolls, so where the table scrolls (six or more members, a
// phone, 200% zoom) focusing a bar that is out of view scrolls it in and the sentence closes; the bar's numbers stay
// visible and the sentence stays its accessible name. Upgrade if pilot hiring owners read packs that wide.

type Member = PackPreview['members'][number];

export function PackOverview({ preview }: { preview: PackPreview }) {
  const t = useTranslations('decisionPack');
  const { members, competencies, counts } = preview;
  return (
    <>
      <div className="flex flex-col gap-2.5">
        <p className="text-meta font-semibold text-text-2">{t('overview.eyebrow', { job: preview.job })}</p>
        <h2 id="preview-title" className="font-display text-title tracking-tight text-text">
          {t('overview.title')}
        </h2>
        <p className="max-w-[66ch] text-[16px] leading-6 text-text-2">
          {t('preview.lead', { count: members.length, competencies: competencies?.length ?? 0 })}
        </p>
      </div>
      {preview.note && (
        <section
          aria-labelledby="pack-note"
          className="rounded-card border border-s-4 border-border border-s-text bg-surface p-4 shadow-1"
        >
          <h3 id="pack-note" className="text-meta font-semibold text-text-2">
            {t('overview.note')}
          </h3>
          <p className="mt-1.5 text-body whitespace-pre-line text-text">{preview.note}</p>
          <p className="mt-2 text-meta text-text-2">{t('overview.signed', { workspace: preview.workspace })}</p>
        </section>
      )}
      {members.length === 0 && <p className="text-body text-text">{t('overview.empty')}</p>}
      <Tiles preview={preview} />
      {members.length > 0 && competencies && <SideBySide members={members} competencies={competencies} />}
      <p className="text-meta text-text-2">{t('overview.asOf', { date: counts.asOf })}</p>
    </>
  );
}

function Tiles({ preview }: { preview: PackPreview }) {
  const t = useTranslations();
  const { members, competencies, counts } = preview;
  const [top] = members;
  // No member's levels to read (every assessment replaced): nothing was observed, so the tile is not yet available.
  const met = competencies && members.some((m) => m.levels) ? metCompetencies(competencies, members).length : null;
  const basis = {
    basis: 'observed',
    basisLabel: t('ranking.observed'),
    notAvailableLabel: t('decisionPack.overview.notAvailable'),
  } as const;
  const steps = [
    ['formedRead', counts.cvsRead],
    ['formedAssessed', counts.assessed],
    ['formedPack', members.length],
  ] as const;
  // Relative to the widest step: an assessment can rest on evidence other than a read CV.
  const widest = Math.max(...steps.map(([, n]) => n));
  return (
    <section aria-label={t('decisionPack.overview.tiles')}>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-4">
        <li className="flex">
          <StatTile
            {...basis}
            label={t('decisionPack.overview.top')}
            value={top ? String(top.backedScore) : null}
            detail={
              top &&
              (top.backedScore === 0
                ? t('decisionPack.overview.topNone')
                : t('decisionPack.overview.topDetail', { name: top.name ?? t('ranking.unnamed') }))
            }
          />
        </li>
        <li className="flex">
          <StatTile
            {...basis}
            label={t('decisionPack.overview.met')}
            value={
              top && competencies && met !== null
                ? t('decisionPack.overview.metValue', { met, total: competencies.length })
                : null
            }
            detail={top && met === 0 ? t('decisionPack.overview.metNone') : undefined}
          />
        </li>
        <li className="flex">
          <StatTile
            {...basis}
            label={t('decisionPack.overview.assessed')}
            value={
              top ? t('decisionPack.overview.assessedValue', { assessed: counts.assessed, read: counts.cvsRead }) : null
            }
            detail={top && t('decisionPack.overview.assessedDetail', { read: counts.cvsRead })}
          />
        </li>
        <li className="flex">
          <Card className="flex w-full flex-col gap-2">
            <h3 className="text-meta font-semibold text-text-2">{t('decisionPack.overview.formed')}</h3>
            {top ? (
              <>
                <ValueBasis basis="observed" label={t('ranking.observed')} />
                <ol className="flex flex-col gap-1.5 text-body text-text">
                  {steps.map(([key, n]) => (
                    <li key={key} className="flex flex-col gap-1">
                      <span className="flex justify-between gap-3">
                        <span>{t(`decisionPack.overview.${key}`)}</span>{' '}
                        <strong className="font-semibold tabular-nums">{n}</strong>
                      </span>
                      {/* The funnel's shape; the numbers above are the content. */}
                      <span aria-hidden="true" className="block h-1.5 rounded-full bg-surface-subtle">
                        <span
                          className="block h-full rounded-full bg-text"
                          style={{ width: `${widest ? (n / widest) * 100 : 0}%` }}
                        />
                      </span>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <ValueBasis basis="not-available" label={t('decisionPack.overview.notAvailable')} />
            )}
          </Card>
        </li>
      </ul>
    </section>
  );
}

function SideBySide({
  members,
  competencies,
}: {
  members: Member[];
  competencies: NonNullable<PackPreview['competencies']>;
}) {
  const t = useTranslations('decisionPack.overview');
  const unnamed = useTranslations('ranking')('unnamed');
  const format = useFormatter();
  const nameOf = (m: Member | undefined) => m?.name ?? unnamed;
  const firstName = (m: Member | undefined) => (m?.name ? (m.name.split(' ')[0] ?? m.name) : unnamed);
  const line = overviewLine(competencies, members);
  const list = (names: string[]) => format.list(names, { type: 'conjunction' });
  return (
    <section aria-labelledby="pack-side-by-side" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id="pack-side-by-side" className="text-section text-text">
          {t('table')}
        </h3>
        <p className="text-meta text-text-2">{t('levels')}</p>
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-2 text-meta text-text-2">
        <li className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="score-solid h-2.5 w-4.5 rounded-xs" />
          {t('legendProven')}
        </li>
        <li className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="score-hatch h-2.5 w-4.5 rounded-xs inset-ring inset-ring-border" />
          {t('legendClaimed')}
        </li>
        <li className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="score-solid h-3.5 w-0.75 rounded-xs" />
          {t('legendNeeded')}
        </li>
      </ul>
      <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-1">
        {/* oxlint-disable jsx-a11y/no-redundant-roles, jsx-a11y/no-interactive-element-to-noninteractive-role -- explicit
            table roles: WebKit and Firefox drop the semantics of a table laid out as blocks (the phone layout). */}
        <table
          role="table"
          aria-labelledby="pack-side-by-side"
          className="w-full border-collapse text-start text-body max-sm:block"
        >
          {/* At phone width each cell names its member instead (AIV-P1-176). */}
          <thead role="rowgroup" className="max-sm:hidden">
            <tr role="row" className="border-b border-border">
              <th
                role="columnheader"
                scope="col"
                className="px-4 py-2.5 text-start text-meta font-semibold text-text-2"
              >
                {t('competency')}
              </th>
              {members.map((m) => (
                <th
                  key={m.candidateId}
                  role="columnheader"
                  scope="col"
                  className="px-4 py-2.5 text-start font-semibold text-text"
                >
                  {nameOf(m)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" className="max-sm:block">
            {competencies.map((c) => (
              <tr
                key={c.competencyId}
                role="row"
                className="border-b border-border last:border-b-0 max-sm:block max-sm:py-2"
              >
                <th
                  role="rowheader"
                  scope="row"
                  className="min-w-40 px-4 py-2 text-start font-medium text-text max-sm:block"
                >
                  {c.name}
                  <span className="block text-meta font-normal text-text-2 tabular-nums">
                    {t('weight', { weight: c.weightPercent, needed: c.needed })}
                  </span>
                </th>
                {members.map((m) => (
                  <td
                    role="cell"
                    key={m.candidateId}
                    className="px-4 py-1 max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:justify-between max-sm:gap-x-3"
                  >
                    <span className="text-meta text-text-2 sm:hidden">{nameOf(m)}</span>
                    <Cell row={m.levels?.find((r) => r.competencyId === c.competencyId)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {/* oxlint-enable jsx-a11y/no-redundant-roles, jsx-a11y/no-interactive-element-to-noninteractive-role */}
      </div>
      {line && (
        <p className="text-body text-text">
          {line.key === 'none'
            ? t('none')
            : line.key === 'closest'
              ? t('closest', { name: firstName(members[line.leader]), list: list(line.on) })
              : t('metLine', {
                  name: firstName(members[line.leader]),
                  count: line.met.length,
                  total: line.total,
                  list: list(line.met),
                })}
        </p>
      )}
    </section>
  );
}

/** One member on one competency: the bar with "proven / if claims hold", its sentence on hover, focus and tap. */
function Cell({ row }: { row: NeedRow | undefined }) {
  const t = useTranslations();
  if (!row) return <span className="text-meta text-text-2">{t('decisionPack.overview.notAvailable')}</span>;
  const { proven, claimed, needed } = row;
  const detail = t('decisionPack.overview.detail', {
    proven,
    upTo: claimed,
    needed,
    state: proven > needed ? 'above' : proven === needed ? 'meets' : 'short',
    short: needed - proven,
  });
  return (
    <Tooltip openOnTap content={detail}>
      <NeedLevelBar
        tabIndex={0}
        proven={proven}
        claimed={claimed}
        needed={needed}
        text={t('decisionPack.overview.cell', { proven, upTo: claimed })}
        label={detail}
        unavailableLabel={t('score.unavailable')}
      />
    </Tooltip>
  );
}
