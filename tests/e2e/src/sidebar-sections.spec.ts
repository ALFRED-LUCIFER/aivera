import { expect } from '@playwright/test';
import { test } from './auth.ts';

// AIV-P1-188: Talent pool, Decision packs and Value dashboard are recruiter sections. A hiring owner holds `member`
// only, so the sidebar leaves them out and the server answers 404 at each address.
test('a hiring owner sees no Talent pool, Decision packs or Value dashboard, and gets a 404 at each', async ({
  hiringOwner: page,
}) => {
  await page.goto('/app');
  const primary = page.getByRole('navigation', { name: 'Primary' });
  await expect(primary.getByRole('link', { name: /^My desk/ })).toBeVisible();
  for (const name of ['Talent pool', 'Decision packs', 'Value dashboard'])
    await expect(primary.getByRole('link', { name }), name).toHaveCount(0);
  for (const section of ['pool', 'packs', 'value']) {
    expect((await page.goto(`/app/${section}`))?.status(), section).toBe(404);
    await expect(page.getByRole('heading', { level: 1, name: 'We could not find that page.' }), section).toBeVisible();
  }
});
