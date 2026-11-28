import { defaultTimeZone, getTranslations } from '@credalent/i18n';
import { expect, type Page } from '@playwright/test';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-165 §17, shared by pilot-a11y.spec.ts and pilot-journey.spec.ts: names come from en.json through the app's
// own translator, so a copy change there does not break these specs.
export const t = await getTranslations('en', defaultTimeZone);

type Theme = (typeof themes)[number];

/** Switches theme as the app's own toggle does (shell services/dom.ts): the attribute now, the cookie for the next render. */
export async function setTheme(page: Page, theme: Theme) {
  await page.context().addCookies([{ name: 'theme', value: theme, url: page.url() }]);
  await page.evaluate((value) => {
    document.documentElement.dataset['theme'] = value;
  }, theme);
  // Colour transitions (120 ms) read as low contrast to axe until they end.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
}

/** axe clean in light and in dark, ending in light. Client state (an open dialog, a preview) survives the switch. */
export async function expectAccessibleInBothThemes(page: Page) {
  for (const theme of themes.toReversed()) {
    await setTheme(page, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
  }
}

/**
 * Tab from the top of the page reaches every visible action (links, buttons, form fields, summaries, tabindex stops),
 * and each element Tab focuses shows the house focus ring (`:focus-visible` outline, packages/ui/src/styles.css; a
 * visually hidden radio shows it on its label). Elements a modal hides (aria-hidden, inert) and roving tabindex=-1
 * items are not Tab stops, so they are not counted. Fails naming what was missed or ringless.
 * Mutation checks: focus styles removed on /sign-in -> failed "ringless"; a button that blurs on focus -> failed "missed";
 * SegmentedControl's label ring removed (packages/ui/src/RadioGroup.tsx) -> the scorecard failed "ringless".
 */
export async function expectKeyboardPath(page: Page) {
  const count = await page.evaluate(() => {
    // A radio group is one Tab stop (its checked radio, else its first); arrow keys move inside it.
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page: evaluate serialises only this body
    const radioTabStop = (el: HTMLElement) => {
      if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true;
      const group = [
        ...document.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${CSS.escape(el.name)}"]`),
      ];
      return el === (group.find((r) => r.checked) ?? group.find((r) => !r.disabled));
    };
    for (const el of document.querySelectorAll('[data-kbd]')) el.removeAttribute('data-kbd');
    const actions = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter(
      (el) =>
        !el.matches(':disabled') &&
        el.tabIndex >= 0 &&
        !el.closest('[aria-hidden="true"], [inert]') &&
        el.checkVisibility({ visibilityProperty: true }) &&
        radioTabStop(el),
    );
    actions.forEach((el, i) => el.setAttribute('data-kbd', String(i)));
    // Start the walk at the top: Tab moves on from the focused element, and body takes focus only with a tabindex.
    document.body.tabIndex = -1;
    document.body.focus();
    return actions.length;
  });
  const reached = new Set<string>();
  const ringless: string[] = [];
  for (let press = 0; press < count * 2 + 40 && reached.size < count; press++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el.closest('nextjs-portal')) return null;
      // A visually hidden radio (SegmentedControl, FilterTabs) draws its ring on its label: read that.
      const style = getComputedStyle(el.matches('.sr-only') ? (el.closest('label') ?? el) : el);
      // Outline only: a resting box-shadow would pass an element that shows no focus at all.
      const ring = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60);
      return { id: `${el.tagName}:${name}`, kbd: el.getAttribute('data-kbd'), ring };
    });
    if (!at) continue;
    if (at.kbd !== null) reached.add(at.kbd);
    if (!at.ring) ringless.push(at.id);
  }
  const missed = await page.evaluate(
    (seen) =>
      [...document.querySelectorAll<HTMLElement>('[data-kbd]')]
        .filter((el) => !seen.includes(el.getAttribute('data-kbd') ?? ''))
        .map((el) => `${el.tagName}:${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60)}`),
    [...reached],
  );
  await page.evaluate(() => document.body.removeAttribute('tabindex'));
  expect({ missed, ringless: [...new Set(ringless)] }).toEqual({ missed: [], ringless: [] });
}

export const widths = [1280, 1440] as const;

/**
 * §17's Scenario Outline for the screen as it is now: at 1280 and 1440, axe clean in light and dark, and the keyboard
 * path whole. Tab order and the outline do not change with the theme, so the walk runs once per width.
 */
export async function expectScreenAccessible(page: Page) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expectAccessibleInBothThemes(page);
    await expectKeyboardPath(page);
  }
}
