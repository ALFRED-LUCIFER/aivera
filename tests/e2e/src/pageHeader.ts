import { expect, type Page } from '@playwright/test';

// AIV-P1-202: every recruiter page draws the shared PageHeader: breadcrumb (detail pages) above one h1, with the
// description under it.
export async function expectSharedHeader(page: Page, title: string, crumb: string | null) {
  const h1 = page.getByRole('heading', { level: 1 });
  await expect(h1).toHaveCount(1);
  await expect(h1).toHaveText(title);
  const description = h1.locator('xpath=..').locator('> div');
  await expect(description).not.toHaveText('');
  await expect(description).toHaveClass(/text-text-2/);
  const crumbNav = page.locator('#content').getByRole('navigation', { name: 'Breadcrumb' }).first();
  if (crumb === null) {
    await expect(crumbNav).toHaveCount(0);
    return;
  }
  await expect(crumbNav).toContainText(crumb);
  const [nav, heading] = [await crumbNav.boundingBox(), await h1.boundingBox()];
  expect(nav?.y).toBeLessThan(heading?.y ?? 0);
}
