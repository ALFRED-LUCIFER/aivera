'use client';
// AIV-P1-263: the selected candidate's panel, board S.3 (docs/01-design/artboards/SimpleResults.dc.html). Deviations:
// - the legend reads "Solid: proven by evidence", not "Solid: verified": a proven level may rest on submitted work,
//   and "verified" here means independently corroborated (owner decision 1, 5 Dec 2026);
// - each bar is the shared NeedLevelBar (solid proven, hatched from the CV, tick the need), named in words;
// - "Invite to interview" opens the shared choose-for-interview preview, offered only to members the server allows.

import { useTranslations } from '@credalent/i18n/react';
import { Button, MatchRing, NeedLevelBar, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { rowName, type CandidateRow } from '../domain/ranking.ts';
import { scored, verifiedPercent } from '../domain/simple.ts';
import { NotYet } from './ScoreCell.tsx';
import { SuggestionBadge } from './RankingTable.tsx';

export function SkillPanel({
  rows,
  personId,
  jobId,
  onInvite,
}: {
  rows: CandidateRow[];
  personId: string | null;
  jobId: string;
  onInvite?: ((applicationId: string) => void) | undefined;
}) {
  const t = useTranslations();
  const ranked = scored(rows);
  const row = ranked.find((r) => r.personId === personId);
  return (
    <section
      aria-labelledby="skill-panel"
      className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5 shadow-1"
    >
      <h2 id="skill-panel" className="text-meta font-semibold text-text-2">
        {t('ranking.simple.panel.title')}
      </h2>
      {!row ? (
        <p className="text-body text-text-2">{t('ranking.simple.panel.none')}</p>
      ) : (
        <Selected row={row} total={ranked.length} jobId={jobId} onInvite={onInvite} />
      )}
    </section>
  );
}

function Selected({
  row,
  total,
  jobId,
  onInvite,
}: {
  row: ReturnType<typeof scored>[number];
  total: number;
  jobId: string;
  onInvite?: ((applicationId: string) => void) | undefined;
}) {
  const t = useTranslations();
  const { score } = row;
  const name = rowName(row, t('ranking.unnamed'), t('ranking.nameNotRead'));
  const percent = verifiedPercent(score);
  // A claims-only row states its band's range and tied positions, as in the table (AIV-P1-277).
  const { band, tiedTo } = score;
  const caption =
    score.upperBound <= score.backedScore
      ? t('score.backed', { backed: score.backedScore })
      : band
        ? t('score.backedUpToBandCompact', { backed: score.backedScore, from: band.from, to: band.to })
        : t('score.backedUpToCompact', { backed: score.backedScore, upTo: score.upperBound });
  return (
    <>
      <div className="flex items-center gap-4">
        <MatchRing
          value={score.backedScore}
          label={caption}
          unit={t('ranking.simple.matchUnit')}
          percentSign={t('ranking.simple.percentSign')}
          unavailableLabel={t('score.unavailable')}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-meta text-text-2">
            {tiedTo
              ? t('ranking.simple.panel.tiedOf', { from: score.rank, to: tiedTo, total })
              : band
                ? t('ranking.claimsOnly')
                : t('ranking.simple.panel.rankOf', { rank: score.rank, total })}
          </span>
          <h3 className="font-display text-card font-bold text-text">{name}</h3>
          <SuggestionBadge score={score} />
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <div className="flex flex-col">
          <dt className="order-2 text-meta text-text-2">{t('ranking.simple.panel.atNeedLabel')}</dt>
          <dd className="font-display text-section font-semibold tabular-nums">
            {t('ranking.simple.panel.atNeed', { meets: score.meetsNeed, count: score.competencyCount })}
          </dd>
        </div>
        <div className="flex flex-col">
          <dt className="order-2 text-meta text-text-2">{t('ranking.simple.panel.verifiedLabel')}</dt>
          <dd className="font-display text-section font-semibold tabular-nums">
            {percent === null ? <NotYet /> : t('ranking.simple.percent', { value: percent })}
          </dd>
        </div>
      </dl>
      <ul className="flex flex-col gap-1">
        {score.skills.map((s) => (
          <li key={s.name} className="flex flex-col">
            <span className="text-meta text-text">{s.name}</span>
            <NeedLevelBar
              proven={s.proven}
              claimed={s.claimed}
              needed={s.levelNeeded}
              text={t('ranking.simple.panel.barText', { proven: s.proven, needed: s.levelNeeded })}
              label={
                s.claimed > s.proven
                  ? t('ranking.simple.panel.barClaimed', {
                      name: s.name,
                      proven: s.proven,
                      claimed: s.claimed,
                      needed: s.levelNeeded,
                    })
                  : t('ranking.simple.panel.bar', { name: s.name, proven: s.proven, needed: s.levelNeeded })
              }
              unavailableLabel={t('score.unavailable')}
            />
          </li>
        ))}
      </ul>
      <p className="text-meta text-text-2">{t('ranking.simple.panel.legend')}</p>
      <div className="flex flex-wrap gap-2">
        {onInvite && (
          <Button aria-label={t('ranking.simple.inviteFor', { name })} onClick={() => onInvite(row.id)}>
            {t('ranking.simple.invite')}
          </Button>
        )}
        {/* profileHref builds the path from opaque ids, which typed routes cannot check. */}
        <Link href={profileHref(row.personId, jobId) as Route} className={buttonClassName('secondary')}>
          {t('ranking.simple.panel.fullProfile')}
        </Link>
      </div>
    </>
  );
}
