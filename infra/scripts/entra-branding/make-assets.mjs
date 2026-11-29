// Renders the Company branding images from the Logo and SignIn artboards. Run once after a brand change,
// commit the PNGs: `node infra/scripts/entra-branding/make-assets.mjs` (needs the repo's Playwright Chromium
// and network for Google Fonts). Sizes are Entra's limits; apply.sh checks the byte limits.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
// Playwright is a dependency of tests/e2e, not of the repo root.
const { chromium } = createRequire(join(here, '../../../tests/e2e/package.json'))('@playwright/test');
const out = join(here, 'assets');
const mark = `data:image/png;base64,${readFileSync(join(here, '../../../apps/web/public/brand/credalent-mark.png')).toString('base64')}`;
const fonts =
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400&family=Bricolage+Grotesque:wght@700&display=block">';
// Logo artboard: ink tile, corner radius a quarter of the tile; wordmark Bricolage 700 at 72% of the tile height.
// ring: the SignIn artboard outlines the tile so it reads on the ink panel.
const tile = (px, ring = 'none') =>
  `<img src="${mark}" width="${px}" height="${px}" style="display:block;border-radius:${px / 4}px;box-shadow:${ring}">`;
const tick =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#FFE873" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

const assets = [
  {
    file: 'banner-logo.png',
    w: 245,
    h: 36,
    html: `<div style="display:flex;align-items:center;gap:10px;height:36px">${tile(36)}<span style="font:700 26px/1 'Bricolage Grotesque';letter-spacing:-0.01em;color:#1B1720">Credalent</span></div>`,
  },
  { file: 'square-logo.png', w: 200, h: 200, html: tile(200) }, // 200, not Entra's 240 maximum: 240 px is over its 10 KB cap
  { file: 'favicon.png', w: 32, h: 32, html: tile(32) },
  {
    // The SignIn artboard's ink panel. Content sits in the left 860 px so the split layout's crop keeps it.
    file: 'background.png',
    w: 1920,
    h: 1080,
    opaque: true,
    html: `<div style="width:1920px;height:1080px;background:#1B1720;color:#F4F1F6;box-sizing:border-box;padding:64px;display:flex;flex-direction:column">
      <div style="display:flex;align-items:center;gap:12px">${tile(40, '0 0 0 1px #4A4355')}<span style="font:700 24px/1 'Bricolage Grotesque';letter-spacing:-0.01em">Credalent</span></div>
      <div style="margin:auto 0;max-width:760px;display:flex;flex-direction:column;gap:32px">
        <p style="margin:0;font:700 64px/1.08 'Bricolage Grotesque';letter-spacing:-0.03em;max-width:14ch">Hire on <mark style="background:#FFE873;color:#1B1720;padding:0 8px;border-radius:6px">evidence</mark>, not claims.</p>
        <ul style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:18px;font:400 22px/32px 'Hanken Grotesk';color:#D9D3E0">
          ${[
            'Every score cites the work it rests on.',
            'Claims are labelled as claims.',
            'Nobody is rejected automatically.',
          ]
            .map(
              (t) =>
                `<li style="display:flex;gap:14px;align-items:flex-start"><span style="margin-top:5px;display:flex">${tick}</span>${t}</li>`,
            )
            .join('')}
        </ul>
      </div></div>`,
  },
];

const browser = await chromium.launch();
try {
  for (const a of assets) {
    const page = await browser.newPage({ viewport: { width: a.w, height: a.h } });
    await page.setContent(`<!doctype html>${fonts}<body style="margin:0;background:transparent">${a.html}</body>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, a.file), omitBackground: !a.opaque, type: 'png' });
    await page.close();
  }
} finally {
  await browser.close();
}
