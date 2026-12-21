import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'assets/brand');
const icon = await readFile(path.join(root, 'ui/app-icon.svg'), 'utf8');
const iconUrl =
  'data:image/svg+xml;base64,' + Buffer.from(icon).toString('base64');
const css = await readFile(path.join(root, 'ui/brand.css'), 'utf8');
const form = await readFile(path.join(root, 'ui/automation.html'), 'utf8');
const wordmark = form
  .match(/<header class="wordmark">.*?<\/header>/s)[0]
  .replace('./app-icon.svg', iconUrl);
const executablePath =
  process.env.CHROME_PATH ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find(existsSync);

await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath });
try {
  // Render the actual UI lockup at device resolution, including its native lettering and spacing.
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({
      colorScheme,
      deviceScaleFactor: 8,
      viewport: { width: 192, height: 128 },
    });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css}
      body { margin: 0; height: 100vh; display: grid; place-items: center; background: var(--canvas);
             font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
      #logo { display: grid; place-items: center; padding: 2px; }
      #mark { display: block; width: 64px; height: 64px; }
      </style><div id="logo">${wordmark}</div>`);
    await page.locator('img').evaluate((img) => img.decode());
    await page.locator('#logo').screenshot({
      path: path.join(output, `appraise-ai-logo-${colorScheme}.png`),
    });
    if (colorScheme === 'light') {
      await page.screenshot({
        path: path.join(output, 'appraise-ai-marketplace.png'),
      });
    }
    await page.locator('#logo').evaluate((el, url) => {
      const img = new Image();
      img.id = 'mark';
      img.src = url;
      el.replaceWith(img);
    }, iconUrl);
    await page.locator('#mark').evaluate((img) => img.decode());
    await page.locator('#mark').screenshot({
      path: path.join(output, `appraise-ai-mark-${colorScheme}.png`),
    });
    await page.close();
  }
} finally {
  await browser.close();
}
