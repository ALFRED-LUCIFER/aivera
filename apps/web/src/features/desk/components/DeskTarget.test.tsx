// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { monthlyTarget } from '@credalent/insights';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DeskTarget } from './DeskTarget.tsx';

// AIV-P2-016: the monthly target card.

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const today = new Date('2026-11-18T08:00:00Z');
const show = (target: ReturnType<typeof monthlyTarget>, settingsHref: '/app/settings' | null = null) =>
  render(
    <IntlProvider {...intl}>
      <DeskTarget target={target} today={today} settingsHref={settingsHref} />
    </IntlProvider>,
  );

describe('Scenario: The monthly target separates observed from projected', () => {
  it('"0 closed" carries Observed, "2 likely to close" carries Projection, with the days left', () => {
    show(monthlyTarget(15, { closedThisMonth: 0, likely: 2, open: 5 }, '2026-11-18'));
    expect(screen.getByRole('heading', { level: 2, name: 'November target: 15 jobs closed' })).toBeTruthy();
    // Each figure and its marker share one line, so the marker reads as that figure's basis.
    expect(screen.getByText('Observed').parentElement?.textContent).toBe('0 closedObserved');
    expect(screen.getByText('Projection').parentElement?.textContent).toBe('2 likely to closeProjection');
    expect(screen.getByText('12 days left in the month')).toBeTruthy();
  });
});

describe('Scenario: No target means no number', () => {
  it('shows "Set a monthly target" and no closed or projected figure', () => {
    show(monthlyTarget(0, { closedThisMonth: 3, likely: 2, open: 5 }, '2026-11-18'));
    expect(screen.getByText('Set a monthly target')).toBeTruthy();
    expect(screen.queryByText(/\d/)).toBeNull();
    expect(screen.queryByText('Observed')).toBeNull();
    expect(screen.queryByText('Projection')).toBeNull();
  });

  it('an admin gets a link to Settings', () => {
    show(monthlyTarget(0, { closedThisMonth: 0, likely: 0, open: 0 }, '2026-11-18'), '/app/settings');
    expect(screen.getByRole('link', { name: 'Set a monthly target' }).getAttribute('href')).toBe('/app/settings');
  });
});
