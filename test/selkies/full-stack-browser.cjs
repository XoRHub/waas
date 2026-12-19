// Browser path test for a DISPOSABLE private stack; no public host or data.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { createHash, X509Certificate } = require('node:crypto');
const { installViewerInstrumentation, verifyViewerSettings } = require('./viewer-settings.cjs');
const { verifyManagedDisplayMode } = require('./managed-display-test.cjs');
const { chromium } = require(process.env.WAAS_TEST_PLAYWRIGHT_MODULE || 'playwright');
const cleanError = error => String(error.stack ?? error)
  .replace(/(?:#token=|[?&]token=)[A-Za-z0-9_-]+/g, '[credential omitted]');

const leaf = new X509Certificate(readFileSync(process.env.WAAS_STACK_BROWSER_CERT || 'browser.crt'));
const hash = createHash('sha256').update(leaf.publicKey.export({type: 'spki', format: 'der'})).digest('base64');
const portal = 'https://portal.localhost';
const workspaceID = process.env.WAAS_STACK_WORKSPACE_ID || readFileSync('workspace.id', 'utf8').trim();
const authPassword = readFileSync(process.env.WAAS_STACK_ADMIN_PASSWORD_FILE || 'secrets/admin-password', 'utf8').trim();
assert.match(workspaceID, /^[a-z0-9-]+$/);
const relayPort = Number(process.env.WAAS_STACK_RELAY_PORT || '18443');
assert.ok(Number.isInteger(relayPort) && relayPort >= 1024 && relayPort <= 65535,
  'the private listener must use a valid non-privileged loopback port');
const viewer = new URL('/workspaces/' + workspaceID + '/connect', portal).href;

(async () => {
  const browser = await chromium.launch({
    ...(process.env.WAAS_TEST_CHROME ? { executablePath: process.env.WAAS_TEST_CHROME } : {}),
    args: [
      '--ignore-certificate-errors-spki-list=' + hash,
      '--host-resolver-rules=MAP *.localhost 127.0.0.1:' + relayPort,
      '--no-proxy-server', '--disable-dev-shm-usage', '--disable-http2',
    ],
  });
  try {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'en-US',
      ...(process.env.WAAS_TEST_LOW_RESOLUTION === '1'
        ? {viewport:{width:864, height:544}} : {}),
    });
    const page = await ctx.newPage();
    const closed = new Set(), received = new Set();
    const socks = [], lifecycle = new Map();
    const start = Date.now();
    const sentSizes = [], vncUpgrades = [];
    const guacOpcodes = new Map();
    const cdp = await ctx.newCDPSession(page);
    const vncRequests = new Set();
    cdp.on('Network.webSocketCreated', ({requestId, url}) => {
      try { if (new URL(url).pathname === '/ws') vncRequests.add(requestId); } catch { /* not a URL */ }
    });
    cdp.on('Network.webSocketHandshakeResponseReceived', ({requestId, response}) => {
      if (vncRequests.has(requestId)) vncUpgrades.push(response.status);
    });
    await cdp.send('Network.enable');
    const navigationTrace = [];
    ctx.on('response', response => {
      const u = new URL(response.url());
      if (response.request().resourceType() === 'document' && u.hostname.endsWith('.stream.portal.localhost')) {
        const row = {route:u.pathname.endsWith('/bootstrap') ? 'bootstrap' : 'stream document', status:response.status()};
        navigationTrace.push(row);
        if (row.status === 502) void response.text().then(value => {
          row.kind = ({'lab relay unavailable':'lab relay', 'stream unavailable':'stream gateway'})[value.trim()] ?? 'other';
        }).catch(() => undefined);
      }
      else if (u.origin === portal && /\/(connect|waas-viewer-zone)$/.test(u.pathname))
        navigationTrace.push({route:u.pathname.endsWith('/connect') ? 'connect' : 'viewer zone', status:response.status()});
    });
    const observeSockets = target => target.on('websocket', ws => {
      const {pathname} = new URL(ws.url());
      if (pathname === '/ws' || pathname.endsWith('/api/websockets')) {
        socks.push(ws);
        lifecycle.set(ws, {kind:pathname === '/ws' ? 'vnc' : 'selkies', openedMs:Date.now()-start});
      }
      if (pathname.endsWith('/api/websockets')) ws.on('framesent', ({payload}) => {
        const m = typeof payload === 'string' && /^r,(\d{1,5})x(\d{1,5}),(display[12])$/.exec(payload);
        if (m && sentSizes.length < 24) sentSizes.push([Number(m[1]), Number(m[2]), m[3]]);
      });
      ws.on('framereceived', ({payload}) => {
        received.add(ws);
        const event = lifecycle.get(ws);
        if (event) event.firstDataMs ??= Date.now()-start;
        if (pathname !== '/ws' || typeof payload !== 'string') return;
        const op = /^\d{1,2}\.([a-z]{2,12})[,;]/.exec(payload)?.[1];
        if (op && guacOpcodes.size < 48) guacOpcodes.set(op,(guacOpcodes.get(op) ?? 0)+1);
      });
      ws.on('close', () => { closed.add(ws); const event = lifecycle.get(ws); if (event) event.closedMs = Date.now()-start; });
    });
    observeSockets(page);
    ctx.on('page', target => { if (target !== page) observeSockets(target); });
    await installViewerInstrumentation(ctx);
    const capture = name => process.env.WAAS_TEST_SCREENSHOT_DIR ?
      page.screenshot({path:join(process.env.WAAS_TEST_SCREENSHOT_DIR,name + '.png')}) : undefined;

    const eventually = async (probe, label, timeout = 12000) => {
      const until = Date.now() + timeout;
      while (!await probe() && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.ok(await probe(), label);
    };
    const readDesktop = (command, ...args) => execFileSync(process.env.WAAS_TEST_KUBECTL || 'kubectl', [
      '-n', process.env.WAAS_TEST_PROBE_NS, 'exec', process.env.WAAS_TEST_PROBE_POD,
      '-c', process.env.WAAS_TEST_PROBE_CONTAINER, '--', 'env',
      'DISPLAY=:1', process.env.WAAS_TEST_SELKIES_ONLY === '1' ? 'XAUTHORITY=/run/waas-xauth/Xauthority' : 'XAUTHORITY=/tmp/waas/Xauthority', command, ...args,
    ], {encoding:'utf8',timeout:10000});
    const printPodSummary = async () => {
      if (!process.env.WAAS_TEST_KUBECTL || !process.env.WAAS_TEST_PROBE_POD) return;
      try {
        const pod = JSON.parse(execFileSync(process.env.WAAS_TEST_KUBECTL, ['-n', process.env.WAAS_TEST_PROBE_NS,
          'get', 'pod', process.env.WAAS_TEST_PROBE_POD, '-o', 'json'], {encoding:'utf8',timeout:9000}));
        console.log('Private pod container health:', pod.status?.containerStatuses?.map(x => ({name:x.name,
          ready:x.ready, restarts:x.restartCount, reason:x.lastState?.terminated?.reason,
          exitCode:x.lastState?.terminated?.exitCode})));
        const resourceState = execFileSync(process.env.WAAS_TEST_KUBECTL, ['-n', process.env.WAAS_TEST_PROBE_NS,
          'exec', process.env.WAAS_TEST_PROBE_POD, '-c','selkies','--','sh','-c',
          'for f in memory.current memory.peak memory.max; do [ ! -r /sys/fs/cgroup/$f ] || printf "%s %s\\n" "$f" "$(cat /sys/fs/cgroup/$f)"; done'],
          {encoding:'utf8',timeout:8500,stdio:['ignore','pipe','ignore']});
        console.log('Streamer memory counters:', resourceState.split('\n').filter(line => /^memory\.(current|peak|max) (\d+|max)$/.test(line)));
      } catch { console.log('Private pod health unavailable.'); }
    };
    const login = async () => {
      await page.goto(portal, { waitUntil: 'domcontentloaded' });
      const status = await page.evaluate(async (password) => (await fetch('/api/v1/auth/login', {
        headers:{'Content-Type':'application/json'}, method:'POST',
        body: JSON.stringify({ username: 'admin', password }),
      })).status, authPassword);
      assert.equal(status, 200, 'real portal API login');
    };
    const stream = async () => {
      await page.goto(viewer, { waitUntil: 'domcontentloaded' });
      const handle = await page.locator('iframe').elementHandle({ timeout: 35000 }).catch(error => {
        console.log('Viewer navigation responses before iframe:', navigationTrace.slice(-12));
        throw error;
      });
      const child = await handle.contentFrame();
      assert.ok(child, 'the real portal rendered a viewer iframe');
      await child.waitForURL(u => u.hostname.endsWith('.stream.portal.localhost') &&
        u.pathname.endsWith('/'), {timeout:40000, waitUntil:'domcontentloaded'}).catch(error => {
        console.log('Viewer navigation responses:', navigationTrace.slice(-12));
        throw error;
      });
      const mediaForViewer = () => socks.findLast(x => new URL(x.url()).hostname === new URL(child.url()).hostname &&
        new URL(x.url()).pathname.endsWith('/api/websockets'));
      await eventually(() => {
        const media = mediaForViewer();
        return media && received.has(media) && !closed.has(media);
      }, 'real browser did not receive data from an open Selkies gateway socket', 30000);
      const media = mediaForViewer();
      assert.equal(new URL(media.url()).search, '', 'the media token must not travel in a query');
      return { child, media };
    };

    const verifyVNCFallback = async first => {
      let marker;
      if (process.env.WAAS_TEST_DISPLAY_MODE) {
        const output = readDesktop('sh','-ec', 'umask 077; log=$(mktemp /tmp/waas-fallback.XXXXXX); ' +
          'nohup /tmp/stack-probe </dev/null >"$log" 2>&1 & printf "%s %s\n" "$!" "$log"').trim();
        marker = /^(\d+) (\/tmp\/waas-fallback\.[A-Za-z0-9]{6})$/.exec(output);
        assert.ok(marker && Number(marker[1]) > 1, 'live VNC probe did not start');
      }
      try {
      if (marker) await eventually(() => /^ready$/m.test(readDesktop('cat',marker[2])), 'VNC marker did not map');
      const fallback = page.getByRole('button', { name: /use vnc/i });
      const prior = new Set(socks);
      const fallbackResult = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `/api/v1/workspaces/${workspaceID}/connect`,
        {timeout:14000}).catch(() => undefined);
      await fallback.click({ timeout: 12000 });
      const response = await fallbackResult;
      console.log('VNC fallback connect response:', response?.status() ?? 'no request');
      await eventually(() => socks.some(ws => !prior.has(ws) && new URL(ws.url()).pathname === '/ws' && received.has(ws)),
        'the portal VNC fallback did not receive data from guacd', 22000).catch(error => {
        console.log('New VNC WebSockets:', socks.filter(ws => !prior.has(ws) && new URL(ws.url()).pathname === '/ws')
          .map(ws => ({received:received.has(ws), closed:closed.has(ws)})));
        console.log('VNC WebSocket HTTP status codes:', vncUpgrades.slice(-8));
        throw error;
      });
      await page.locator('canvas:visible').first().waitFor({state:'visible', timeout:12000});
      await eventually(() => closed.has(first.media), 'switching fallback left the Selkies stream open');
      console.log('User-selected VNC fallback connected to guacd; Selkies was closed.');
      await page.waitForFunction(requireMarker => Array.from(document.querySelectorAll('canvas')).some(canvas => {
        if (canvas.width < 64 || canvas.height < 64 || !canvas.getBoundingClientRect().width) return false;
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        for (const x of [0.2, 0.4, 0.6, 0.8]) for (const y of [0.2, 0.4, 0.6, 0.8]) {
          const [r,g,b,a] = ctx.getImageData(Math.floor(canvas.width*x), Math.floor(canvas.height*y), 1, 1).data;
          if (a > 0 && (requireMarker ? b > 100 && b > 1.6*Math.max(r,g) : Math.max(r,g,b) > 24)) return true;
        }
        return false;
      }), Boolean(marker), {timeout:28000,polling:250});
      console.log(marker ? 'The VNC fallback rendered the known blue live X11 probe.' :
        'The VNC fallback received nonblack pixels on the live canvas.');
      await capture('managed-vnc-fallback');
      } finally {
        console.log('VNC opcode counts (no payload):', Object.fromEntries(guacOpcodes));
        if (marker) try { readDesktop('sh','-c','kill "$1" 2>/dev/null || true; rm -f -- "$2"','sh',marker[1],marker[2]); }
        catch { /* the disposable pod may have shut down */ }
      }
    };
    const verifyLogout = async first => {
      const second = await stream();
      assert.notEqual(new URL(second.media.url()).hostname, new URL(first.media.url()).hostname,
        'starting a fresh Selkies session must use a distinct origin');
      const status = await page.evaluate(async () =>
        (await fetch('/api/v1/auth/logout', {method:'POST'})).status);
      assert.equal(status, 204, 'real API logout');
      await eventually(() => closed.has(second.media), 'logout did not close the live Selkies socket', 10000);
      console.log('Real API logout closed an already-open Selkies tunnel.');
    };

    await login();
    const first = await stream();
    console.log('Real portal and API opened the provisioned Pod’s Selkies tunnel.');
    if (process.env.WAAS_TEST_DISPLAY_MODE) {
      assert.ok(process.env.WAAS_TEST_PROBE_POD && process.env.WAAS_TEST_PROBE_NS && process.env.WAAS_TEST_PROBE_CONTAINER,
        'managed display verification requires the actual desktop Pod');
      await printPodSummary();
      let displayError;
      try {
        await verifyManagedDisplayMode({
          page, child:first.child, mode:process.env.WAAS_TEST_DISPLAY_MODE,
          readDesktopMonitors: () => readDesktop('xrandr','--listmonitors'),
          readWindowManager: () => readDesktop('pgrep','-xo','xfwm4').trim(),
          startRegionProbe: ({x,y,w,h}, key) => {
            assert.ok([x,y,w,h].every(Number.isInteger) && ['k','m'].includes(key));
            const output = readDesktop('sh', '-ec',
              'umask 077; log=$(mktemp /tmp/waas-region.XXXXXX); ' +
              'nohup /tmp/stack-probe --region "$@" </dev/null >"$log" 2>&1 & ' +
              'printf "%s %s\n" "$!" "$log"', 'sh', ...[x,y,w,h,key].map(String)).trim();
            const fields = /^(\d+) (\/tmp\/waas-region\.[A-Za-z0-9]{6})$/.exec(output);
            assert.ok(fields && Number(fields[1]) > 1, 'could not start the private X11 probe');
            return {
              read: () => readDesktop('cat', fields[2]),
              stop: () => readDesktop('sh','-c','kill "$1" 2>/dev/null || true; rm -f -- "$2"', 'sh', fields[1], fields[2]),
            };
          },
        });
      } catch (error) {
        displayError = error;
        console.log('The managed display UI checks did not all pass; trying the independent VNC and logout checks.');
        console.error(cleanError(error));
        await printPodSummary();
        console.log('Viewer navigation, status codes only:', navigationTrace.slice(-12));
        console.log('Selkies media socket states:', socks.filter(ws => new URL(ws.url()).pathname.endsWith('/api/websockets'))
          .slice(-8).map(ws => ({received:received.has(ws), closed:closed.has(ws)})));
        console.log('Decoded display/policy state at failure:', await first.child.evaluate(() => ({
          codec: window.__waasCodec,
          decoded: window.__waasDecode,
          resizeAllowed: window.__waasLabPolicy?.enable_resize?.value,
          secondScreenAllowed: window.__waasLabPolicy?.second_screen?.value,
          socketCloseCodes: window.__waasLabCloseCodes,
        })).catch(() => undefined));

      }
      console.log('Selected resolution messages (width, height, display):', sentSizes);
      let fallbackError, logoutError;
      try { await verifyVNCFallback(first); }
      catch (error) { fallbackError = error; console.error(cleanError(error)); await printPodSummary(); }
      try { await verifyLogout(first); }
      catch (error) { logoutError = error; console.error(cleanError(error)); }
      console.log('Media socket lifecycle (relative ms):', [...lifecycle.values()].slice(-12));
      if (displayError) throw displayError;
      if (fallbackError) throw fallbackError;
      if (logoutError) throw logoutError;
      return;
    }

    const only = process.env.WAAS_TEST_SELKIES_ONLY === '1';
    let decodeError;
    try {
      if (only) assert.match(readDesktop('xrandr','--current'), /current 1920 x 1080/);
      // The unmodified ARM/AMD bundle can pad the H.264 frame to a 16-pixel
      // block. Keep validating the actual X11 geometry separately.
      await first.child.waitForFunction(stock => /^avc1\./i.test(window.__waasCodec || '') &&
        (window.__waasDecode?.join('x') === '1920x1080' ||
          (stock && window.__waasDecode?.join('x') === '1920x1088')), only, {timeout: 65000, polling: 150});
      console.log('Chrome decoded H.264 from the 1920x1080 workspace.');
      await capture('managed-selkies');
    } catch (error) {
      decodeError = error;
      console.log('Decode was not confirmed before timeout; continuing independent checks.');
      console.log('Decoder at timeout:', await first.child.evaluate(() => ({
        codec: window.__waasCodec, decoded: window.__waasDecode, policyReceived: Boolean(window.__waasLabPolicy),
      })).catch(() => undefined));
    }
    const logs = process.env.WAAS_TEST_PROBE_POD ? () => execFileSync(
      process.env.WAAS_TEST_KUBECTL || './k',
      ['-n', process.env.WAAS_TEST_PROBE_NS, 'logs', process.env.WAAS_TEST_PROBE_POD,
        '-c', 'selkies', '--tail=400'], {encoding:'utf8', timeout:8000}) : undefined;
    if (only) {
      assert.equal(await page.getByRole('button', { name: /use vnc/i }).count(), 0, 'Selkies-only must not advertise VNC');
      const status = await page.evaluate(async (id) => (await fetch('/api/v1/workspaces/' + id + '/connect', {
        headers:{'Content-Type':'application/json'}, method:'POST', body:JSON.stringify({protocol:'vnc'}),
      })).status, workspaceID);
      assert.ok(status >= 400 && status < 500, 'explicit VNC request must fail closed');
    }
    let settingsError;
    try {
      if (!only) await verifyViewerSettings({page, ...first, closed, logs, expectVideo:!decodeError});
    } catch (error) {
      settingsError = error;
      console.log('Settings assertions did not all pass; continuing the independent VNC and logout checks.');
    }
    let inputError;
    try {
      if (process.env.WAAS_TEST_PROBE_POD) {
        function probeHas(marker) {
          try {
            execFileSync(process.env.WAAS_TEST_KUBECTL || 'kubectl', ['-n', process.env.WAAS_TEST_PROBE_NS, 'exec', process.env.WAAS_TEST_PROBE_POD,
              '-c', process.env.WAAS_TEST_PROBE_CONTAINER, '--', 'grep', '-qx', marker, '/tmp/stack-probe.log'],
              {stdio: ['ignore', 'ignore', 'ignore'], timeout: 5000});
            return true;
          } catch { return false; }
        }
        const surface = await first.child.frameElement();
        await surface.scrollIntoViewIfNeeded();
        const bounds = await surface.boundingBox();
        assert.ok(bounds && bounds.width && bounds.height, 'live portal viewer is visible');
        await page.mouse.click(bounds.x + bounds.width/2, bounds.y + bounds.height/2);
        await eventually(() => probeHas('pointer'), 'actual workspace did not receive mouse input');
        await page.keyboard.press('k');
        await eventually(() => probeHas('keyboard'), 'actual workspace did not receive keyboard input');
        console.log('Mouse and keyboard reached the real Kubernetes desktop.');
        await capture('managed-selkies-input');
      }
    } catch (error) {
      inputError = error;
      console.log('Managed pointer/keyboard did not pass; continuing the independent VNC and logout checks.');
    }
    if (only) {
      const sessionID = new URL(first.media.url()).pathname.split('/')[2];
      const status = await page.evaluate(async ({workspaceID, sessionID}) =>
        (await fetch('/api/v1/workspaces/' + workspaceID + '/sessions/' + sessionID + '/selkies/end',
          {method:'POST'})).status, {workspaceID, sessionID});
      assert.equal(status, 204, 'ending Selkies-only closes its viewer grant');
      await eventually(() => closed.has(first.media), 'ending Selkies-only left its socket open');
    } else await verifyVNCFallback(first);
    await verifyLogout(first);
    if (settingsError || decodeError || inputError) throw settingsError || decodeError || inputError;
  } finally { await browser.close(); }
})().catch(err => {
  console.error(cleanError(err));
  process.exitCode = 1;
});
