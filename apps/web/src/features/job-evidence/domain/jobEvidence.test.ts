import { describe, expect, it } from 'vitest';
import {
  columnOrder,
  draftReady,
  noRequestKey,
  nothingBacked,
  requestLine,
  thinnestColumn,
  type EvidenceColumn,
  type EvidenceRow,
} from './jobEvidence.ts';

// AIV-P1-105: the Evidence page's rules. Synthetic cast and ids only (docs/00-product/personas.md).
const COLUMNS: EvidenceColumn[] = [
  { competencyId: 'llm', name: 'LLM systems in production', needed: 4 },
  { competencyId: 'retrieval', name: 'Retrieval and evaluation', needed: 4 },
  { competencyId: 'arabic', name: 'Arabic and bilingual NLP', needed: 2 },
];
const row = (personId: string, cells: EvidenceRow['cells']): EvidenceRow => ({
  personId,
  name: personId,
  cells,
  nothingBacked: false,
  needsMet: false,
});

describe('the thinnest column over the top 10', () => {
  // SAFETY: mutation check: `backed` counting 'claim' as backed -> this test failed (Arabic read backed for 2 of 3)
  it('counts Supporting or better as backed, and a claim or nothing cited as zero', () => {
    const rows = [
      row('sara', { llm: 'strong', retrieval: 'strong', arabic: 'claim' }),
      row('huda', { llm: 'medium', retrieval: 'strong', arabic: 'strong' }),
      row('omar', { llm: 'supporting', retrieval: 'claim', arabic: null }),
    ];
    expect(thinnestColumn(COLUMNS, rows)).toEqual({ column: COLUMNS[2], backed: 1, top: 3 });
  });

  it('reads only the top 10 rows, and takes the heaviest column on a tie', () => {
    const top = Array.from({ length: 10 }, (_, i) =>
      row(`p${i}`, { llm: 'claim', retrieval: 'claim', arabic: 'claim' }),
    );
    const below = Array.from({ length: 5 }, (_, i) => row(`q${i}`, { llm: 'strong', retrieval: null, arabic: null }));
    expect(thinnestColumn(COLUMNS, [...top, ...below])).toEqual({ column: COLUMNS[0], backed: 0, top: 10 });
  });

  it('is null with nobody ranked', () => {
    expect(thinnestColumn(COLUMNS, [])).toBeNull();
  });
});

describe('the request line', () => {
  const sent = new Date('2026-11-10T06:00:00.000Z');
  it('says where the open request stands, with its send time, and "none" with none open', () => {
    const requests = [
      { candidateId: 'omar', status: 'quiet' as const, sentAt: sent, followUpsSent: 2 },
      { candidateId: 'priya', status: 'draft' as const, sentAt: null, followUpsSent: 0 },
    ];
    expect(requestLine(requests, 'omar')).toEqual({ status: 'quiet', sentAt: sent.toISOString() });
    expect(requestLine(requests, 'priya')).toEqual({ status: 'draft', sentAt: null });
    expect(requestLine(requests, 'arjun')).toEqual({ status: 'none' });
    expect(requestLine([{ candidateId: 'arjun', status: 'closed', sentAt: sent, followUpsSent: 0 }], 'arjun')).toEqual({
      status: 'none',
    });
  });
});

describe('the column order', () => {
  it('is heaviest first, then the higher level needed', () => {
    const rubric = [
      { name: 'Python service engineering', weightPercent: 15, levelNeeded: 3 },
      { name: 'Cost and reliability', weightPercent: 15, levelNeeded: 2 },
      { name: 'LLM systems in production', weightPercent: 25, levelNeeded: 4 },
      { name: 'Product judgement', weightPercent: 15, levelNeeded: 3 },
    ];
    expect(rubric.toSorted(columnOrder).map((c) => c.name)).toEqual([
      'LLM systems in production',
      'Python service engineering',
      'Product judgement',
      'Cost and reliability',
    ]);
  });
});

const withRequest = (personId: string, request?: EvidenceRow['request']): EvidenceRow => ({
  personId,
  name: personId,
  cells: {},
  nothingBacked: false,
  needsMet: false,
  ...(request && { request }),
});

describe('"Request evidence from N" (AIV-P1-107)', () => {
  it('counts only "Draft ready" requests, in rank order', () => {
    const rows = [
      withRequest('priya', { status: 'draft', sentAt: null }),
      withRequest('sara', { status: 'sent', sentAt: '2026-11-18T06:00:00.000Z' }),
      withRequest('omar', { status: 'draft', sentAt: null }),
      withRequest('arjun', { status: 'none' }),
      withRequest('huda'),
      withRequest('maria', { status: 'draft', sentAt: null }),
    ];
    expect(draftReady(rows).map((r) => r.personId)).toEqual(['priya', 'omar', 'maria']);
    expect(draftReady([withRequest('arjun', { status: 'none' })])).toEqual([]);
  });
  it('takes at most 10 at a time, the highest ranked first', () => {
    const rows = Array.from({ length: 12 }, (_, i) => withRequest(`p${i}`, { status: 'draft', sentAt: null }));
    expect(draftReady(rows).map((r) => r.personId)).toEqual(rows.slice(0, 10).map((r) => r.personId));
  });
});

// AIV-P1-278: the next step for those with nothing backed, and the wording of a row with no open request.
describe('nothing backed (AIV-P1-278)', () => {
  it('lists those with nothing backed, in rank order', () => {
    const rows = [
      { ...row('youssef', { llm: 'strong' }), nothingBacked: false },
      { ...row('lukas', { llm: 'claim' }), nothingBacked: true },
      { ...row('paolo', { llm: null }), nothingBacked: true },
    ];
    expect(nothingBacked(rows).map((r) => r.personId)).toEqual(['lukas', 'paolo']);
  });

  // SAFETY: mutation check: noRequestKey returned 'notNeeded' with needs unmet -> this test failed.
  it('reads "Not requested yet" until every mandatory competency meets its need, then "Not needed"', () => {
    expect(noRequestKey({ needsMet: false })).toBe('notRequested');
    expect(noRequestKey({ needsMet: true })).toBe('notNeeded');
  });
});
