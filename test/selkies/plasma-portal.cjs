// End-to-end quality gate for dedicated Plasma workspaces on the private WaaS relay.
const assert = require('node:assert/strict');
const { createHash, X509Certificate } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { installViewerInstrumentation } = require('./viewer-settings.cjs');
const { chromium } = require(process.env.WAAS_TEST_PLAYWRIGHT_MODULE || 'playwright');

const portal = 'https://portal.localhost';
const dual = process.env.WAAS_STACK_DUAL === '1';
const zone = '.stream.portal.localhost';
const idPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const report = (event, details) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...details }));

async function waitFor(probe, message, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await probe();
    if (result) return result;
    await delay(50);
  }
  assert.fail(message);
}

function collectSockets(page) {
  const sockets = [];
  page.on('websocket', (socket) => {
    const url = new URL(socket.url());
    if (!url.hostname.endsWith(zone) || !url.pathname.endsWith('/api/websockets')) return;
    const grant = { origin: 'https://' + url.host, id: url.pathname.split('/')[2], frames: 0, closed: false };
    sockets.push(grant);
    socket.on('framereceived', () => grant.frames++);
    socket.on('close', () => { grant.closed = true; });
  });
  return sockets;
}

async function openViewer(page, id, sockets) {
  const next = sockets.length;
  await page.goto(portal + '/workspaces/' + id + '/connect', { waitUntil: 'domcontentloaded' });
  const frame = page.frameLocator('iframe');
  await frame.locator('.toggle-handle').waitFor({ timeout: 35000 });
  const socket = await waitFor(() => sockets.slice(next).find((item) => item.frames && !item.closed),
    'No live media socket delivered frames', 35000);
  const viewer = await page.locator('iframe').elementHandle().then((element) => element.contentFrame());
  await viewer.waitForFunction(() => /^avc1\./i.test(window.__waasCodec || '') &&
    window.__waasDecode?.join('x') === '1920x1080', null, { timeout: 35000 });
  assert.equal(await page.getByText('Settings', { exact: true }).count(), 0, 'Duplicate settings chrome');
  const policy = await viewer.evaluate(() => {
    const settings = window.__waasLabPolicy || {};
    return {
      clipboard: settings.enable_clipboard?.value ?? settings.clipboard_enabled?.value,
      resize: settings.enable_resize?.value,
      second: settings.second_screen?.value,
      sidebar: settings.ui_show_sidebar?.value,
      crf: settings.video_crf?.default,
      framerate: settings.framerate?.default,
      bitrate: settings.video_bitrate?.default,
      macOption: settings.mac_option_as_alt?.value,
      keysOnly: settings.keyboard_keys_only?.value,
      minSide: settings.resize_min_short_side?.value,
    };
  });
  assert.ok([false, 'false'].includes(policy.clipboard), 'Plasma clipboard must stay disabled');
  assert.equal(policy.resize, dual);
  assert.equal(policy.second, dual);
  assert.equal(policy.sidebar, true);
  assert.equal(policy.crf, Number(process.env.WAAS_STACK_VIDEO_CRF || 18));
  if (process.env.WAAS_STACK_FRAMERATE) assert.equal(policy.framerate, Number(process.env.WAAS_STACK_FRAMERATE));
  if (process.env.WAAS_STACK_VIDEO_BITRATE) assert.equal(policy.bitrate, Number(process.env.WAAS_STACK_VIDEO_BITRATE));
  if (process.env.WAAS_STACK_SELKIES_231 === "1") {
    assert.equal(policy.macOption, true);
    assert.equal(policy.keysOnly, false);
    assert.equal(policy.minSide, 720);
    report("Selkies 2.3.1 client settings received", {macOption:policy.macOption,keysOnly:policy.keysOnly,minSide:policy.minSide});
  }
  return { viewer, socket };
}

async function resize(page, viewer) {
  for (const [width, height] of [[1440, 940], [960, 540]]) {
    await page.setViewportSize({ width, height });
    await viewer.waitForFunction(({ width, height }) => {
      const surface = [...document.querySelectorAll('.video-container video, #videoCanvas')]
        .find((element) => element.getBoundingClientRect().width > 0);
      const box = surface?.getBoundingClientRect();
      return window.__waasDecode?.join('x') === '1920x1080' && innerWidth === width &&
        innerHeight === height && box && Math.abs(box.width - Math.min(width, height * 16/9)) < 2 &&
        Math.abs(box.height - Math.min(height, width * 9/16)) < 2;
    }, { width, height }, { timeout: 12000 });
  }
}

function plasmaOutputs(outer = false) {
  const namespace = process.env.WAAS_STACK_KDE_NAMESPACE;
  const pod = process.env.WAAS_STACK_KDE_POD;
  if (!namespace && !pod) return null;
  assert.ok(/^waas-[a-z0-9-]+-stack-validation(?:-[a-z0-9]+)?$/.test(namespace));
  assert.ok(/^stack-validation(?:-[a-z0-9]+)?$/.test(pod));
  const command = outer
    ? 'XDG_RUNTIME_DIR=/tmp/waas-desktop-runtime WAYLAND_DISPLAY=/run/waas-wayland/session/display.sock wayland-info'
    : 'plasma=$(pgrep -u 1000 -xo plasmashell); while IFS= read -r -d "" setting; do case "$setting" in WAYLAND_DISPLAY=*|XDG_RUNTIME_DIR=*|DBUS_SESSION_BUS_ADDRESS=*) export "$setting";; esac; done < "/proc/$plasma/environ"; wayland-info';
  const output = execFileSync('kubectl', ['-n', namespace, 'exec', pod, '-c', 'desktop', '--', 'bash', '-ec', command],
    {encoding:'utf8',timeout:10000});
  return [...output.matchAll(/logical_x: (-?\d+), logical_y: (-?\d+)\s+logical_width: (\d+), logical_height: (\d+)/g)]
    .map(match => match.slice(1).map(Number)).sort((a,b) => a[0] - b[0]);
}

async function verifyDual(page, viewer, primarySocket, seconds) {
  if (!await viewer.locator('aside.sidebar.is-open').count()) {
    await viewer.locator('.toggle-handle').click();
  }
  const screen = viewer.getByRole('button', {name:'Screen Settings', exact:true});
  if (await screen.getAttribute('aria-expanded') === 'false') await screen.click();
  const add = viewer.getByRole('button', {name:/^(Add a second screen|Add Screen \+)$/}).filter({visible:true});
  await add.click({timeout:15000});
  const right = viewer.locator('.screen-placement-overlay').getByRole('button',{name:'►',exact:true});
  let secondSockets = [];
  const observePopup = popup => { secondSockets = collectSockets(popup); };
  page.context().once('page', observePopup);
  const [second] = await Promise.all([page.context().waitForEvent('page', {timeout:15000}), right.click()]);
  try {
    await second.setViewportSize({width:960,height:540});
    await second.waitForURL(u => u.origin === primarySocket.origin && /^#display2-right(?:&|$)/.test(u.hash),
      {timeout:20000, waitUntil:'domcontentloaded'}).catch(error => {
        const url = new URL(second.url());
        report('second viewer navigation failed', {
          scheme: url.protocol, sameOrigin: url.origin === primarySocket.origin,
          displayFragment: /^#display2-(right|left|top|bottom)(?:&|$)/.test(url.hash),
        });
        throw error;
      });
    await second.waitForFunction(() => /^avc1\./i.test(window.__waasCodec || '') &&
      window.__waasDecode?.join('x') === '1920x1080', null, {timeout:40000});
    await viewer.waitForFunction(() => window.__waasDecode?.join('x') === '1920x1080');
    assert.equal(primarySocket.closed,false);
    let nativeOutputs;
    if (process.env.WAAS_STACK_KDE_NAMESPACE) {
      try {
        nativeOutputs = await waitFor(() => {
          const current = plasmaOutputs();
          return current.length === 2 && current[0][0] + current[0][2] === current[1][0] &&
            current[0][1] === current[1][1] && current;
        }, 'Plasma did not realize two separate Wayland outputs', 30000);
      } catch (error) {
        report('native output reconciliation failed', { plasma: plasmaOutputs(), selkies: plasmaOutputs(true) });
        throw error;
      }
      report('two adjacent native Plasma outputs', {outputs:nativeOutputs});
    }
    report('two independent full HD viewers decoded', {});
    await second.setViewportSize({width:800,height:450});
    await second.waitForFunction(() => window.__waasDecode?.join('x') === '1600x900', null, {timeout:30000});
    assert.equal(await viewer.evaluate(() => window.__waasDecode?.join('x')), '1920x1080');
    if (nativeOutputs) {
      const resized = await waitFor(() => {
        const current = plasmaOutputs();
        return current.length === 2 && current[0].every((value,index) => value === nativeOutputs[0][index]) &&
          current[1][0] === nativeOutputs[1][0] && current[1][1] === nativeOutputs[1][1] &&
          Math.abs(current[1][2] * 6 - nativeOutputs[1][2] * 5) <= 6 &&
          Math.abs(current[1][3] * 6 - nativeOutputs[1][3] * 5) <= 6 && current;
      }, 'Plasma did not resize the secondary output independently', 30000);
      report('native secondary resized independently', {outputs:resized});
    }
    report('secondary resized independently', {});
    await second.setViewportSize({width:960,height:540});
    try {
      await second.waitForFunction(() => window.__waasDecode?.join('x') === '1920x1080', null, {timeout:30000});
    } catch (error) {
      report('secondary resolution restoration failed', {
        browser: await second.evaluate(() => ({width: innerWidth, height: innerHeight, decode: window.__waasDecode})),
        plasma: plasmaOutputs(), selkies: plasmaOutputs(true),
      });
      throw error;
    }
    if (nativeOutputs) {
      await waitFor(() => JSON.stringify(plasmaOutputs()) === JSON.stringify(nativeOutputs),
        'Plasma did not restore both native output geometries', 30000);
    }
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      assert.equal(primarySocket.closed, false, 'Primary disconnected during dual-screen soak');
      assert.equal(second.isClosed(), false, 'Secondary browser closed during dual-screen soak');
      assert.equal(await second.evaluate(() => window.__waasDecode?.join('x')), '1920x1080');
      assert.ok(secondSockets.some(socket => socket.frames > 0) &&
        secondSockets.every(socket => !socket.closed), 'Secondary disconnected during soak');
      await delay(Math.min(1000, until - Date.now()));
    }
    report('dual full HD soak completed', {seconds});
  } finally {
    await second.close();
  }
  assert.equal(primarySocket.closed,false, 'Closing secondary interrupted primary');
  if (process.env.WAAS_STACK_KDE_NAMESPACE) {
    await waitFor(() => plasmaOutputs().length === 1, 'Closing secondary did not restore one Plasma output');
  }
}

async function endSession(page, workspace, socket) {
  const status = await page.evaluate(async ({ workspace, session }) =>
    (await fetch('/api/v1/workspaces/' + workspace + '/sessions/' + session + '/selkies/end',
      { method: 'POST' })).status, { workspace, session: socket.id });
  assert.equal(status, 204, 'Session revocation failed');
  socket.ended = true;
  await waitFor(() => socket.closed, 'Revocation left the media socket open');
}

(async () => {
  assert.equal(process.env.WAAS_PRIVATE_LAB, '1', 'Use disposable workspaces on a private stack');
  const ids = (process.env.WAAS_STACK_WORKSPACE_IDS || process.env.WAAS_STACK_WORKSPACE_ID || '').split(',');
  assert.ok(ids.every((id) => idPattern.test(id)) && new Set(ids).size === ids.length,
    'Provide distinct disposable workspace IDs');
  const seconds = Number(process.env.WAAS_STACK_SOAK_SECONDS || 90);
  assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 1500,
    'Keep this same-session soak below the 30-minute session expiry');
  const port = Number(process.env.WAAS_STACK_RELAY_PORT || 18443);
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Invalid loopback relay port');
  const cert = new X509Certificate(readFileSync(process.env.WAAS_STACK_BROWSER_CERT));
  const pin = createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const password = readFileSync(process.env.WAAS_STACK_ADMIN_PASSWORD_FILE, 'utf8').trim();
  const browser = await chromium.launch({
    ...(process.env.WAAS_TEST_CHROME ? { executablePath: process.env.WAAS_TEST_CHROME } : {}),
    args: ['--no-proxy-server', '--disable-http2', '--disable-dev-shm-usage',
      '--ignore-certificate-errors-spki-list=' + pin,
      '--host-resolver-rules=MAP *.localhost 127.0.0.1:' + port],
  });
  const opened = [];
  let portalPage;
  try {
    const context = await browser.newContext({ locale: 'en-US', deviceScaleFactor: 2, ...(dual ? {viewport:{width:960,height:540}} : {}) });
    await installViewerInstrumentation(context);
    portalPage = await context.newPage();
    await portalPage.goto(portal, { waitUntil: 'domcontentloaded' });
    const status = await portalPage.evaluate(async (credentials) => (await fetch('/api/v1/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    })).status, { username: process.env.WAAS_STACK_USERNAME || 'admin', password });
    assert.equal(status, 200, 'Lab portal login');

    const views = await Promise.all(ids.map(async (id) => {
      const page = await context.newPage();
      const sockets = collectSockets(page);
      opened.push({ id, page, sockets });
      const { viewer, socket } = await openViewer(page, id, sockets);
      if (dual) {
        await verifyDual(page, viewer, socket, seconds);
        await verifyDual(page, viewer, socket, 3);
        report('second viewer reopened without replacing primary', {});
      }
      else await resize(page, viewer);
      return { id, page, sockets, socket };
    }));
    report('all viewers opened and resized', { sessions: views.length });
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      assert.ok(views.every(({ socket, sockets }) => !socket.closed && sockets.length === 1),
        'A viewer dropped or reconnected during the soak');
      await delay(Math.min(1000, until - Date.now()));
    }
    assert.ok(views.every(({ socket, sockets }) => !socket.closed && sockets.length === 1),
      'A viewer dropped or reconnected at the end of the soak');
    report('stable full HD soak', { seconds, sessions: views.length });

    const [first, ...others] = views;
    await endSession(first.page, first.id, first.socket);
    assert.ok(others.every(({ socket }) => !socket.closed), 'Revoking one session affected another');
    const retiredURL = first.socket.origin + '/selkies/' + first.socket.id + '/';
    const retired = await first.page.goto(retiredURL, { waitUntil: 'domcontentloaded' });
    assert.equal(retired.status(), 401, 'Revoked viewer document was still accessible');
    const fresh = await openViewer(first.page, first.id, first.sockets);
    assert.notEqual(fresh.socket.origin, first.socket.origin, 'Recovery must issue a new viewer origin');
    report('revoked one viewer and recovered on a fresh origin', { isolated: others.length });
    await Promise.all([endSession(first.page, first.id, fresh.socket),
      ...others.map(({ page, id, socket }) => endSession(page, id, socket))]);
  } finally {
    await Promise.allSettled(opened.flatMap(({ id, sockets }) => sockets
      .filter((socket) => !socket.ended && idPattern.test(socket.id))
      .map((socket) => endSession(portalPage, id, socket))));
    await browser.close();
  }
})().catch((error) => {
  // Playwright failures can include the frame URL's viewer credential.
  console.error(String(error.message).replace(/(?:#token=|[?&]token=)[A-Za-z0-9_-]+/g, '[credential omitted]'));
  process.exitCode = 1;
});
