/** @vitest-environment jsdom */
import { getTranslations } from '@credalent/i18n';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { addedKey, type SheetImportView } from '../domain/sheetImport.ts';
import { useSheetImportController } from './useSheetImportController.ts';

// AIV-P1-172 group 2: the mapping proposed once the header row arrives, and what the success line says. Server actions
// and uploads are stubbed; synthetic cast and opaque ids only.
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const ID = '0190d4a2-0000-7000-9000-000000002031';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock('../services/sheetImport.ts', () => ({}));
vi.mock('@/features/files', () => ({
  useDirectUpload: () => ({ state: { phase: 'idle' }, accept: '.csv', onSelect: vi.fn(), reset: vi.fn() }),
}));

const view = (over: Partial<SheetImportView>): SheetImportView => ({
  id: ID,
  jobId: JOB,
  status: 'reading',
  problem: null,
  headers: [],
  mapping: { name: null, email: null, cvLink: null, phone: null },
  rows: [],
  ...over,
});
// What getSheetImport proposes for candidates-12.xlsx's header row (proposeMapping, modules/intake).
const READ = view({
  status: 'mapping',
  headers: ['Full name', 'E-mail', 'Phone', 'Resume URL'],
  mapping: { name: 0, email: 1, cvLink: 3, phone: 2 },
});

describe('Scenario: Columns are proposed once the file is read', () => {
  // SAFETY: mutation check: reseeded on the import id only again -> this test failed (the mapping stayed all empty)
  it('moving from reading to mapping on a refresh shows the proposed columns', () => {
    const { result, rerender } = renderHook(({ v }) => useSheetImportController(JOB, v, {} as never), {
      initialProps: { v: view({}) },
    });
    expect(result.current.mapping).toEqual({ name: null, email: null, cvLink: null, phone: null });
    rerender({ v: READ });
    expect(result.current.mapping).toEqual({ name: 0, email: 1, cvLink: 3, phone: 2 });
    expect(result.current.canConfirmMapping).toBe(true);
    // A change the recruiter makes stays while the step does.
    act(() => result.current.onMappingChange('phone', null));
    rerender({ v: { ...READ } });
    expect(result.current.mapping?.phone).toBeNull();
  });
});

describe('Scenario Outline: The success line says what happens to the CVs', () => {
  it.each([
    ['every CV link was read', { count: 12, read: 12 }, 'added'],
    ['3 CV links could not be read', { count: 12, read: 9 }, 'addedSome'],
    ['no CV link could be read', { count: 12, read: 0 }, 'addedNone'],
  ])('%s', (_case, added, key) => {
    expect(addedKey(added)).toBe(key);
  });

  it('reads as the Gherkin says for each case, and the caption names who is already on the job', async () => {
    const t = await getTranslations('en', 'Asia/Dubai');
    const line = (count: number, read: number) =>
      t(`sheetImport.${addedKey({ count, read })}`, {
        count,
        read,
        missing: count - read,
        title: 'Applied AI Engineer',
      });
    expect(line(12, 12)).toBe('12 people added to Applied AI Engineer. Credalent reads each CV next.');
    expect(line(12, 9)).toBe('12 people added to Applied AI Engineer. Credalent reads 9 CVs next. 3 have no CV yet.');
    expect(line(12, 0)).toBe(
      '12 people added to Applied AI Engineer. None of their CV links could be read. Add their CVs.',
    );
    expect(t('sheetImport.check.captionOnJob', { count: 11, onJob: 1 })).toBe(
      '11 people to add · 1 already on this job',
    );
    expect(t('sheetImport.problems.on_job')).toBe('Already on this job');
  });

  it('counts the CVs of the people added, from the check before adding', async () => {
    const people = Array.from({ length: 12 }, (_, i) => ({
      row: i + 2,
      problem: null,
      name: `Person ${i}`,
      email: `person.${i}@example.com`,
      cv: i < 3 ? ('unreadable' as const) : ('attached' as const),
    }));
    const ready = view({ status: 'ready', rows: [...people, { row: 14, problem: 'on_job' }] });
    const addSheetImport = vi.fn(async () => ({ ok: true }));
    const { result } = renderHook(() => useSheetImportController(JOB, ready, { addSheetImport } as never));
    await act(() => result.current.onAdd());
    expect(result.current.added).toEqual({ count: 12, read: 9 });
  });
});
