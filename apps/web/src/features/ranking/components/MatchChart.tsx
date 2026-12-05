'use client';
// AIV-P1-263: "Match against proof", board S.3 (docs/01-design/artboards/SimpleResults.dc.html): match across,
// verified share up, the top 3 filled. Deviations:
// - the dots name themselves to assistive technology and the same figures follow as a table, but a dot does not open
//   the side panel: the table's match buttons do, one tab stop per row instead of a second set of 21;
// - the lower zone reads "Strong match · ask for proof", not "Strong on paper", which is reserved for claims-only
//   candidates (AIV-P1-165); a candidate with no verified share yet is not plotted, and the line under the chart says
//   how many, so no one is silently left out (AGENTS.md 1.5);
// - the horizontal axis starts at the nearest ten below the lowest match, as the board's 30%, so the dots spread;
// - with every match 0 the card reads "Nothing to plot yet: no one has evidence backing a skill" and draws no axes
//   (AIV-P1-277); the board draws no empty state.

import { useTranslations } from '@credalent/i18n/react';
import { rowName, type CandidateRow } from '../domain/ranking.ts';
import { scored, verifiedPercent } from '../domain/simple.ts';

const W = 620;
const H = 380;
const PAD = { left: 48, right: 16, top: 16, bottom: 40 };
const TOP = 3;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .filter((_, i, all) => i === 0 || i === all.length - 1)
    .join('')
    .toLocaleUpperCase();

export function MatchChart({ rows }: { rows: CandidateRow[] }) {
  const t = useTranslations('ranking');
  const points = scored(rows).flatMap((row, i) => {
    const verified = verifiedPercent(row.score);
    const name = rowName(row, t('unnamed'), t('nameNotRead'));
    return verified === null ? [] : [{ id: row.id, name, match: row.score.backedScore, verified, top: i < TOP }];
  });
  const missing = scored(rows).length - points.length;
  const nothing = scored(rows).every((row) => row.score.backedScore === 0);
  const low = Math.max(0, Math.floor((Math.min(100, ...points.map((p) => p.match)) - 1) / 10) * 10);
  const x = (match: number) => PAD.left + ((match - low) / (100 - low)) * (W - PAD.left - PAD.right);
  const y = (verified: number) => PAD.top + (1 - verified / 100) * (H - PAD.top - PAD.bottom);
  const label = (p: (typeof points)[number]) =>
    t('simple.chart.dot', { name: p.name, match: p.match, verified: p.verified });

  return (
    <section
      aria-labelledby="match-chart"
      className="flex min-w-0 flex-col gap-2.5 rounded-card border border-border bg-surface p-5 shadow-1"
    >
      <h2 id="match-chart" className="font-display text-section text-text">
        {t('simple.chart.title')}
      </h2>
      {/* Every match 0: one line says why the chart is empty, not an intro to marks that are not there (AIV-P1-277). */}
      {nothing ? (
        <p className="text-body text-text">{t('simple.chart.nothing')}</p>
      ) : (
        <p className="text-meta text-text-2">{t('simple.chart.intro')}</p>
      )}
      {/* Nothing to plot draws no axes: an empty scale would read as a finding. The line below says why. */}
      {points.length > 0 && (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full text-text"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an SVG chart: a group of named marks, not a form
          role="group"
          aria-label={t('simple.chart.label', { count: points.length })}
        >
          {/* The two zones the suggestions name: Interview (match 70+, verified 50+) and Verify first (match 60+). */}
          <g aria-hidden="true" className="text-meta">
            <rect
              x={x(Math.max(low, 70))}
              y={y(100)}
              width={x(100) - x(Math.max(low, 70))}
              height={y(50) - y(100)}
              className="fill-ok-bg"
            />
            <rect
              x={x(Math.max(low, 60))}
              y={y(50)}
              width={x(100) - x(Math.max(low, 60))}
              height={y(0) - y(50)}
              className="fill-info-bg"
            />
            <text x={x(100) - 8} y={y(100) + 18} textAnchor="end" className="fill-ok-text font-semibold">
              {t('simple.chart.interviewZone')}
            </text>
            <text x={x(100) - 8} y={y(0) - 10} textAnchor="end" className="fill-info-text font-semibold">
              {t('simple.chart.proofZone')}
            </text>
            <text
              x={(PAD.left + W - PAD.right) / 2}
              y={H - 2}
              textAnchor="middle"
              className="fill-text-2 font-semibold"
            >
              {t('simple.chart.xAxis')}
            </text>
            <text
              x={12}
              y={(PAD.top + H - PAD.bottom) / 2}
              textAnchor="middle"
              transform={`rotate(-90 12 ${(PAD.top + H - PAD.bottom) / 2})`}
              className="fill-text-2 font-semibold"
            >
              {t('simple.chart.yAxis')}
            </text>
            {Array.from({ length: (100 - low) / 10 + 1 }, (_, i) => low + i * 10).map((v) => (
              <text key={`x${v}`} x={x(v)} y={H - 16} textAnchor="middle" className="fill-text-2">
                {t('simple.percent', { value: v })}
              </text>
            ))}
            {[0, 20, 40, 60, 80, 100].map((v) => (
              <g key={`y${v}`}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} className="stroke-border" />
                <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end" className="fill-text-2">
                  {t('simple.percent', { value: v })}
                </text>
              </g>
            ))}
          </g>
          {points.map((p) => (
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an SVG mark, named for assistive technology
            <g key={p.id} role="img" aria-label={label(p)}>
              <title>{label(p)}</title>
              <circle
                cx={x(p.match)}
                cy={y(p.verified)}
                r="11"
                strokeWidth="2"
                className={p.top ? 'fill-text stroke-text' : 'fill-surface stroke-text'}
              />
              <text
                x={x(p.match)}
                y={y(p.verified) + 4}
                textAnchor="middle"
                aria-hidden="true"
                // In the chart's own units: the initials scale with it, as the board draws them inside an 11-unit dot.
                fontSize={9}
                className={`font-bold ${p.top ? 'fill-surface' : 'fill-text'}`}
              >
                {initials(p.name)}
              </text>
            </g>
          ))}
        </svg>
      )}
      {missing > 0 && !nothing && (
        <p className="text-meta text-text-2">{t('simple.chart.notPlotted', { count: missing })}</p>
      )}
      {points.length > 0 && (
        <details className="text-meta">
          <summary className="w-fit cursor-pointer rounded-xs py-2 text-text underline underline-offset-2">
            {t('simple.chart.asTable')}
          </summary>
          <table className="w-full text-start">
            <thead>
              <tr>
                <th scope="col" className="py-1 text-start">
                  {t('columns.candidate')}
                </th>
                <th scope="col" className="py-1 text-end">
                  {t('columns.score')}
                </th>
                <th scope="col" className="py-1 text-end">
                  {t('columns.verified')}
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.id}>
                  <th scope="row" className="py-1 text-start font-normal">
                    {p.name}
                  </th>
                  <td className="py-1 text-end tabular-nums">{t('simple.percent', { value: p.match })}</td>
                  <td className="py-1 text-end tabular-nums">{t('simple.percent', { value: p.verified })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}
