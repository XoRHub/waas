'use strict';
// Fixture-only smoke. This does not open a WaaS portal or measure a protocol.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.WAAS_TEST_PLAYWRIGHT_MODULE || 'playwright');
const origin = new URL(process.argv[2] || 'http://127.0.0.1:8765/');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.ok(!origin.username && !origin.password && origin.pathname === '/' && !origin.search && !origin.hash);

async function main() {
  const browser = await chromium.launch({
    ...(process.env.WAAS_TEST_CHROME ? { executablePath: process.env.WAAS_TEST_CHROME } : {}),
    headless: true,
  });
  try {
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, serviceWorkers: 'block',
    });
    const unexpected = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin.origin) {
        return route.continue();
      }
      unexpected.push(url.origin);
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin.href);
    await page.getByRole('heading', { name: 'Field notes from the river' }).waitFor();
    await page.getByRole('link', { name: 'Journal', exact: true }).click();
    await page.getByRole('heading', { name: 'The field journal' }).waitFor();
    await page.mouse.move(900, 600);
    await page.mouse.wheel(0, 620);
    await page.waitForFunction(() => window.scrollY > 0);
    const gallery = await context.newPage();
    await gallery.goto(new URL('/gallery', origin).href);
    await gallery.getByRole('heading', { name: 'The gallery' }).waitFor();
    assert.equal(await gallery.locator('figure').count(), 6);
    await gallery.close();
    await page.bringToFront();
    await page.getByRole('link', { name: 'Video', exact: true }).click();
    const video = page.locator('video');
    await video.waitFor();
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
    assert.deepEqual(await video.evaluate(v => [v.videoWidth, v.videoHeight]), [1920, 1080]);
    assert.ok(await video.evaluate(v => Math.abs(v.duration - 12) < 0.01));
    await video.evaluate(v => v.play());
    await page.waitForFunction(() => {
      const v = document.querySelector('video');
      return v.currentTime >= 1 && v.getVideoPlaybackQuality().totalVideoFrames > 0;
    });
    await video.evaluate(v => v.pause());
    assert.deepEqual(unexpected, [], 'workload must not fetch external content');
    console.log('Offline Chromium desktop workload: navigation, scrolling, tabs and decoded 1080p video PASS');
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
