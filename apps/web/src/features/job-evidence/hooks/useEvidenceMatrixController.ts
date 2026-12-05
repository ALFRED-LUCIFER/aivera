import { useState } from 'react';
import { FIRST_ROWS } from '@/features/ranking/domain/ranking.ts';
import {
  TOP,
  nothingBacked,
  thinnestColumn,
  type EvidenceMatrixView,
  type JobEvidenceData,
} from '../domain/jobEvidence.ts';

/** The matrix's first rows, as the ranking shows them, until "Show all N"; the footer's rule reads every row. */
export function useEvidenceMatrixController(data: Extract<JobEvidenceData, { status: 'ready' }>): EvidenceMatrixView {
  const [showAll, setShowAll] = useState(false);
  return {
    ...data,
    total: data.rows.length,
    rows: showAll ? data.rows : data.rows.slice(0, FIRST_ROWS),
    thinnest: thinnestColumn(data.columns, data.rows),
    topReady: data.rows.length >= TOP,
    unbacked: nothingBacked(data.rows).length,
    onShowAll: () => setShowAll(true),
  };
}
