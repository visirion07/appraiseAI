import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { startPreview } from '../../scripts/dev.mjs';

const asset = (name) =>
  readFile(
    new URL('../../assets/brand/appraise-ai-' + name + '.png', import.meta.url),
  );
const rgb = (s) =>
  s
    .match(/[\d.]+/g)
    .slice(0, 3)
    .map(Number);
function contrast(a, b) {
  function luminance(color) {
    return rgb(color).reduce((total, n, i) => {
      const v = n / 255;
      return (
        total +
        [0.2126, 0.7152, 0.0722][i] *
          (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  }
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

test('the supplied mark is retained in all PNGs and Jira controls stay legible in both themes', async (t) => {
  const executablePath =
    process.env.CHROME_PATH ||
    [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
    ].find(existsSync);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const { server, url } = await startPreview(0, true);
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const page = await browser.newPage({
    viewport: { width: 1100, height: 840 },
  });
  await page.goto(url + '/?workspace=1&as=admin');
  await page.getByRole('heading', { name: 'Valuation workspace' }).waitFor();
  const source = await readFile(
    new URL('../../ui/appraise-ai-logo.png', import.meta.url),
    'base64',
  );
  const marketplace = await asset('marketplace');
  assert.deepEqual(
    [...marketplace.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10],
  );
  assert.equal(
    marketplace.readUInt32BE(16) * 2,
    marketplace.readUInt32BE(20) * 3,
  );
  assert.ok(marketplace.length < 5_000_000);

  const primary = page.getByRole('button', {
    name: 'Create valuation',
    exact: true,
  });
  const colors = (el) => [
    getComputedStyle(el).color,
    getComputedStyle(el).backgroundColor,
  ];
  for (const mode of ['light', 'dark']) {
    // A user's explicit Jira appearance takes precedence over their system setting.
    await page.emulateMedia({
      colorScheme: mode === 'dark' ? 'light' : 'dark',
    });
    await page.evaluate((value) => {
      document.documentElement.dataset.colorMode = value;
    }, mode);
    const ink = mode === 'light' ? 'rgb(32, 37, 43)' : 'rgb(244, 245, 247)';
    const teal = mode === 'light' ? 'rgb(13, 148, 136)' : 'rgb(45, 212, 191)';
    const wordmark = page.locator('header .wordmark');
    assert.equal(
      await wordmark.evaluate((el) => getComputedStyle(el).color),
      ink,
    );
    assert.equal(
      await wordmark
        .locator('span')
        .evaluate((el) => getComputedStyle(el).color),
      teal,
    );
    await page.mouse.move(0, 0);
    const normal = await primary.evaluate(colors);
    const white = 'rgb(255, 255, 255)';
    assert.equal(normal[0], white);
    assert.ok(contrast(...normal) >= 4.5);
    await page.keyboard.press('Tab');
    await primary.focus();
    assert.ok(await primary.evaluate((el) => el.matches(':focus-visible')));
    assert.deepEqual(await primary.evaluate(colors), normal);
    await primary.hover();
    const hover = await primary.evaluate(colors);
    assert.deepEqual(hover, [white, 'rgb(15, 118, 110)']);
    assert.notEqual(normal[1], hover[1]);
    assert.ok(contrast(...hover) >= 4.5);
    await page.mouse.down();
    assert.ok(await primary.evaluate((el) => el.matches(':active')));
    assert.deepEqual(await primary.evaluate(colors), hover);
    await page.mouse.move(0, 0);
    await page.mouse.up();
    assert.deepEqual(await primary.evaluate(colors), normal);
    const active = await page
      .locator('.tabs [aria-current]')
      .first()
      .evaluate(colors);
    assert.ok(contrast(...active) >= 4.5);
    const mark = await wordmark.locator('img').screenshot();
    const variant = await asset('mark-' + mode);
    const full = await asset('logo-' + mode);
    const samples = await page.evaluate(
      async ({ source, reference, full, mark, teal, ink }) => {
        async function pixels(data, crop) {
          const img = new Image();
          img.src = 'data:image/png;base64,' + data;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = crop ? 512 : img.width;
          canvas.height = crop ? 512 : img.height;
          const ctx = canvas.getContext('2d');
          if (crop) ctx.drawImage(img, 288, 24, 915, 915, 0, 0, 512, 512);
          else ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        }
        const [original, exported, lockup, live] = await Promise.all([
          pixels(source, true),
          pixels(reference),
          pixels(full),
          pixels(mark),
        ]);
        const near = (data, i, c, tolerance) =>
          c.every((v, k) => Math.abs(data[i + k] - v) <= tolerance);
        const palettePresent = (data) =>
          [ink, teal].every((c) => {
            for (let i = 0; i < data.length; i += 4)
              if (near(data, i, c, 1)) return true;
            return false;
          });
        const matches = [0, 0],
          union = [0, 0];
        // Antialiased boundary pixels belong to a silhouette at half coverage.
        const light = ink[0] < 128;
        const frameMidpoint = (ink[0] + exported[0]) / 2;
        const houseMidpoint =
          (teal[1] - teal[0] + exported[1] - exported[0]) / 2;
        for (let i = 0; i < exported.length; i += 4) {
          const expected = [
            original[i] > 129,
            original[i + 1] - original[i] > 67,
          ];
          const chroma = exported[i + 1] - exported[i];
          const frame =
            chroma < 30 &&
            (light ? exported[i] < frameMidpoint : exported[i] > frameMidpoint);
          [frame, chroma > houseMidpoint].forEach((actual, k) => {
            if (expected[k] && actual) matches[k]++;
            if (expected[k] || actual) union[k]++;
          });
        }
        return {
          overlap: matches.map((count, i) => count / union[i]),
          lockup: palettePresent(lockup),
          live: palettePresent(live),
        };
      },
      {
        source,
        reference: variant.toString('base64'),
        full: full.toString('base64'),
        mark: mark.toString('base64'),
        teal: rgb(teal),
        ink: rgb(ink),
      },
    );
    assert.ok(
      samples.overlap.every((n) => n > 0.99),
      'Source silhouette overlap: ' + samples.overlap.join(', '),
    );
    assert.ok(
      samples.lockup && samples.live,
      'The exported and embedded lockups both follow the selected theme',
    );
    const semantic = await page.evaluate(() => {
      const roles = ['notice', 'notice success', 'notice warn', 'error'];
      return roles.map((className) => {
        const el = Object.assign(document.createElement('div'), { className });
        document.body.append(el);
        const { color, backgroundColor } = getComputedStyle(el);
        el.remove();
        return [color, backgroundColor];
      });
    });
    assert.equal(new Set(semantic.map((pair) => pair[1])).size, 4);
    assert.ok(semantic.every((pair) => contrast(...pair) >= 4.5));
    if (process.env.APPRAISE_QA_DIR) {
      await mkdir(process.env.APPRAISE_QA_DIR, { recursive: true });
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: path.join(
          process.env.APPRAISE_QA_DIR,
          'workspace-' + mode + '.png',
        ),
      });
    }
  }
});
