// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AccountError from './error.tsx';

afterEach(cleanup);

// AIV-P1-228 Scenario: Loading and error states. A server read cannot be made to fail in the end-to-end run, so the
// error boundary is proven here.
describe('Connected apps when the grants cannot be loaded', () => {
  it('says so, shows no error text, and retries', async () => {
    const retry = vi.fn();
    render(
      <IntlProvider {...await intlConfig('en', 'Asia/Dubai')}>
        <AccountError error={new Error('select from identity.oauth_grant failed')} retry={retry} />
      </IntlProvider>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Your account' })).toBeDefined();
    expect(screen.getByRole('alert').textContent).toContain('We could not load your connected apps. Try again.');
    expect(screen.queryByText(/oauth_grant/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
