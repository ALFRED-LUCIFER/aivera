// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeskStatus } from './DeskStatus.tsx';

// AIV-P1-266 "Empty, loading, error": the desk's loading and error states.

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (state: Parameters<typeof DeskStatus>[0]['state']) =>
  render(
    <IntlProvider {...intl}>
      <DeskStatus state={state} />
    </IntlProvider>,
  );

describe('Scenario Outline: Empty, loading, error', () => {
  it('the desk read is slow: the loading skeleton shows, announced as busy, with no figures', () => {
    show({ status: 'loading' });
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Loading what is waiting…');
    expect(screen.queryByText(/\d/)).toBeNull();
  });

  it('the desk read fails: "We could not load your desk." with "Try again"', async () => {
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    expect(screen.getByRole('alert').textContent).toBe('We could not load your desk. Try again.Try again');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
