const assert = require('node:assert/strict');
const { readFileSync, mkdirSync } = require('node:fs');
const { createHash, X509Certificate } = require('node:crypto');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const localLeaf = new X509Certificate(readFileSync(join(process.env.WAAS_SELKIES_BROWSER_LAB, 'browser.crt')));
const localSPKI = createHash('sha256').update(localLeaf.publicKey.export({type: 'spki', format: 'der'})).digest('base64');
const { installViewerInstrumentation, verifyViewerSettings, verifyDirectionalClipboard } = require('../../../../test/selkies/viewer-settings.cjs');
const { chromium } = require(process.env.WAAS_TEST_PLAYWRIGHT_MODULE || 'playwright');

const host = 'ad0b638e-2b9f-45dd-9395-5e9dd61562ea.stream.portal.localhost';
const base = 'https://' + host + '/selkies/ad0b638e-2b9f-45dd-9395-5e9dd61562ea/';
const portal = 'https://portal.localhost';

(async () => {
  const browser = await chromium.launch({
    ...(process.env.WAAS_TEST_CHROME ? { executablePath: process.env.WAAS_TEST_CHROME } : {}),
    args: [
      ...(process.env.WAAS_DEBUG_CHROME ? ['--log-net-log=' + process.env.WAAS_SELKIES_BROWSER_LAB + '/netlog.json'] : []),
      '--ignore-certificate-errors-spki-list=' + localSPKI,
      '--host-resolver-rules=MAP *.localhost 127.0.0.1:18443',
      '--no-proxy-server', '--disable-dev-shm-usage', '--disable-http2',
    ],
  });
  try {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    if (process.env.WAAS_DEBUG_CHROME) {
      const redact = text => String(text).replace(/[A-Za-z0-9_-]{43,}/g, '[redacted]');
      page.on('console', m => console.log('Browser', m.type(), redact(m.text())));
      page.on('pageerror', e => console.log('Browser error', redact(e.message)));
    }
    const seen = new Set();
    const closed = new Set();
    const received = new Set();
    const sockets = [];
    const socketObjects = [];
    const closedObjects = new Set();
    await installViewerInstrumentation(ctx);
    page.on('response', r => {
      const u = new URL(r.url());
      if (u.hostname === host) seen.add(r.status() + ' ' + u.pathname.replace(base.slice(base.indexOf('/selkies/')), '/'));
    });
    page.on('websocket', ws => {
      sockets.push(ws.url());
      socketObjects.push(ws);
      ws.on('close', () => closedObjects.add(ws));
      ws.on('framereceived', () => received.add(ws.url()));
      ws.on('close', () => closed.add(ws.url()));
    });
    const local = 'https://127.0.0.1:18443';
    const initial = await ctx.request.get(local + new URL(base).pathname, { headers: { Host: host } });
    assert.equal(initial.status(), 401, 'assets require a gateway cookie');
    if (process.env.WAAS_DEBUG_CHROME) {
      console.log('Local browser request:', (await page.goto(local)).status());
    }
    await page.goto(portal);
    await page.locator('iframe').evaluate(el => {
      el.style.cssText = 'width:100%;height:90vh';
    });
    await page.getByRole('button', { name: 'Open Selkies' }).click();
    const frame = page.frames().find(f => f.name() === 'viewer');
    assert.ok(frame);
    await frame.waitForURL(u => u.hostname === host && u.pathname.endsWith('/'), { timeout: 15000 });
    const handshakeOnly = process.env.WAAS_SELKIES_LAB_HANDSHAKE_ONLY === '1';
    if (handshakeOnly) {
      // The loopback TCP/X11 smoke can prove the browser control transport,
      // but MIT-SHM capture needs a local X11 socket on the full test host.
      const sent = !sockets.some(u => u.endsWith("/api/websockets")) && await page.waitForEvent('websocket', {
        predicate: ws => new URL(ws.url()).pathname.endsWith('/api/websockets'),
        timeout: 15000,
      }).catch(() => undefined);
      const connected = sockets.find(u => u.endsWith('/api/websockets')) || sent?.url();
      assert.ok(connected, 'no WWT websocket');
      const until = Date.now() + 5000;
      while (!received.has(connected) && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.ok(received.has(connected), 'no upstream control frames arrived');
    } else {
      try {
        await frame.waitForFunction(() => /^avc1\./i.test(window.__waasCodec || '') &&
          window.__waasDecode?.join('x') === '1920x1080', undefined, { timeout: 65000, polling: 150 });
      } catch (e) {
        console.log('Stream routes:', [...seen].sort());
        console.log('Sockets:', sockets.map(u => new URL(u).pathname));
        console.log('Client:', await frame.title());
        console.log('Decoder:', await frame.evaluate(() => [window.__waasCodec, window.__waasDecode]));
        throw e;
      }
    }

    if (process.env.WAAS_SELKIES_TEST_VIEWER_SETTINGS === '1') {
      const media = socketObjects.find(ws => ws.url().endsWith('/api/websockets'));
      assert.ok(media, 'expected a live authorized stream');
      const logs = () => readFileSync(join(process.env.WAAS_SELKIES_BROWSER_LAB, 'streamer.log'), 'utf8');
      const mode = process.env.WAAS_SELKIES_TEST_CLIPBOARD_MODE || 'false';
      if (mode === 'false') {
        await verifyViewerSettings({page, child:frame, media, closed:closedObjects, expectVideo:!handshakeOnly, logs});
      } else {
        const xclip = args => ['-selection','clipboard', ...args];
        await verifyDirectionalClipboard({child:frame, media, mode, logs,
          seedDesktop: input => execFileSync('xclip', xclip(['-in','-loops','20']),
            {input, stdio:['pipe','ignore','ignore'], timeout:8000}),
          readDesktop: () => execFileSync('xclip', xclip(['-out']), {encoding:'utf8',timeout:5000}),
        });
      }
    }
    if (!handshakeOnly) {
      const probe = process.env.WAAS_SELKIES_LAB_PROBE_LOG;
      assert.ok(probe, 'the full lab needs the X11 input probe');
      const inputs = () => readFileSync(probe, 'utf8').trim().split('\n');
      const waitInput = async (label) => {
        const deadline = Date.now() + 5000;
        while (!inputs().includes(label) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.ok(inputs().includes(label), 'X11 probe did not receive browser ' + label);
      };
      // The pinned client may present a <video> element or a worker
      // canvas, leaving its input canvas hidden. Click the middle of
      // the actual iframe rather than assuming a rendering mode.
      const surface = await frame.frameElement();
      await surface.scrollIntoViewIfNeeded();
      const box = await surface.boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0, 'embedded viewer had no visible iframe');
      const screenshots = process.env.WAAS_SELKIES_LAB_SCREENSHOTS;
      if (screenshots) {
        mkdirSync(screenshots, { recursive: true, mode: 0o700 });
        await surface.screenshot({path: join(screenshots, 'selkies-viewer-before-input.png')});
      }
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await waitInput('pointer');
      const beforeKey = await frame.evaluate(() => window.__waasDecodeCount ?? 0);
      await page.keyboard.press('k');
      await waitInput('keyboard');
      if (screenshots) {
        await frame.waitForFunction(count => (window.__waasDecodeCount || 0) > count, beforeKey, {timeout: 5000});
        await surface.screenshot({path: join(screenshots, 'selkies-viewer-after-input.png')});
      }

      console.log('Verified mouse and keyboard reached the real X11 desktop.');
    }
    const usedSocket = sockets.find(u => u.endsWith('/api/websockets'));
    assert.ok(usedSocket, 'real browser reached WWT WebSocket');
    assert.equal(new URL(usedSocket).search, '', 'no query credential');
    const jar = await ctx.cookies(base);
    const gateway = jar.find(c => c.name === '__Secure-waas-selkies');
    assert.ok(gateway && gateway.httpOnly && gateway.secure && gateway.sameSite === 'Strict');
    for (const route of ['api/tokens', 'api/switch', 'api/file-manager/browse', 'api/print/test']) {
      assert.equal((await ctx.request.get(local + new URL(base).pathname + route, { headers: { Host: host, Cookie: `${gateway.name}=${gateway.value}` } })).status(), 404, 'blocked viewer route: ' + route);
    }
    assert.equal((await ctx.request.post(local + '/lab-revoke', { headers: { Host: 'portal.localhost' } })).status(), 204);
    const start = Date.now();
    while (!closed.has(usedSocket) && Date.now() - start < 3000) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(closed.has(usedSocket), 'already-open WWT stream closed on revocation');
    console.log(handshakeOnly
      ? 'Verified the embedded client received control frames through WWT; video decode not tested in this mode.'
      : 'Decoded 1920x1080 H.264 in the embedded client through WWT.');
    console.log('Verified unauthenticated assets, privileged route blocking and live revocation.');
    console.log('Stream routes:', [...seen].sort());
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(String(err.stack ?? err).replace(/[A-Za-z0-9_-]{43,}/g, '[redacted]')); process.exitCode = 1; });
