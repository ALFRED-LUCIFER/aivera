// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { InterviewRow } from '../domain/interviews.ts';
import { zonedParts } from '../domain/schedule.ts';
import { useScheduleController } from './useScheduleController.ts';

// AIV-P1-282 Scenario: Scheduling pre-adds the owner. Huda Client said on the shortlist link she will join Youssef
// Aziz's interview, Tue 9 Dec 10:00-12:00 Dubai: the dialog opens with her on the panel and that time, and nothing is
// scheduled until Ayesha saves. Synthetic cast.
vi.mock('@credalent/i18n/react', () => ({ useTimeZone: () => 'Asia/Dubai' }));

const [AYESHA, HUDA] = ['0190d4a2-0000-7000-8000-0000000a1e5a', '0190d4a2-0000-7000-8000-0000000d0da1'];
const youssef = {
  id: 'i1',
  interviewerUserId: AYESHA,
  ownerJoin: {
    client: 'Huda Client',
    userId: HUDA,
    times: [{ start: '2026-12-09T06:00:00.000Z', end: '2026-12-09T08:00:00.000Z' }],
  },
} as InterviewRow;

describe('zonedParts', () => {
  it("gives the dialog's date and time fields in the time zone", () => {
    expect(zonedParts('2026-12-09T06:00:00.000Z', 'Asia/Dubai')).toEqual({ date: '2026-12-09', time: '10:00' });
  });
});

describe('Scenario: Scheduling pre-adds the owner', () => {
  it('opens with the hiring owner on the panel and her first time, and schedules nothing until saved', () => {
    const scheduleInterview = vi.fn();
    const { result } = renderHook(() => useScheduleController([], { scheduleInterview }));
    act(() => result.current.onOpen(youssef));
    expect(result.current.panel).toEqual([HUDA]);
    expect([result.current.date, result.current.time]).toEqual(['2026-12-09', '10:00']);
    expect(scheduleInterview).not.toHaveBeenCalled();
    act(() => result.current.onOpen({ ...youssef, ownerJoin: null }));
    expect([result.current.panel, result.current.date]).toEqual([[], '']);
  });
});
