import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PERSONAL_DATA_FIELDS } from '../domain/evidence.ts';
import { item } from './schema.ts';

// AIV-P1-251 "A stored date never reaches a log, telemetry or an error": every free-text column of an evidence item
// (its excerpt, a CV role's dates, where each is written, its limit) is a field the telemetry scrubber redacts.
describe('evidence item columns', () => {
  // SAFETY: mutation check: removed 'dateExcerpt' from PERSONAL_DATA_FIELDS -> this test failed
  it('lists every free-text column in PERSONAL_DATA_FIELDS', () => {
    const text = Object.entries(getTableColumns(item))
      .filter(([, column]) => column.columnType === 'PgText' && !column.enumValues?.length)
      .map(([name]) => name);
    expect(text).toEqual(['excerpt', 'excerptSpan', 'limit', 'dateExcerpt', 'dateExcerptSpan']);
    for (const name of text) expect(PERSONAL_DATA_FIELDS).toContain(name);
  });
});
