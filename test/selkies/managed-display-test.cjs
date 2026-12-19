// Test helpers for a disposable managed X11 workspace only.
const assert = require('node:assert/strict');
const { join } = require('node:path');

async function eventually(fn, label, timeout = 25000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise(resolve => setTimeout(resolve, 125));
  }
  assert.ok(await fn(), label);
}

async function verifyManagedDisplayMode({page, child, mode, readDesktopMonitors, readWindowManager, startRegionProbe}) {
  assert.ok(mode === 'auto' || mode === 'dual');
  assert.equal(typeof readDesktopMonitors, 'function', 'live desktop RandR adapter is required');
  assert.equal(typeof readWindowManager, 'function', 'live desktop window-manager adapter is required');
  await child.waitForFunction(dual => window.__waasLabPolicy?.enable_resize?.value === true &&
    window.__waasLabPolicy?.second_screen?.value === dual && window.__waasDecode?.length === 2 &&
    window.__waasDecode.every(n => Number.isInteger(n) && n > 0),
    mode === 'dual', {timeout: 65000, polling:150});
  const readMonitors = () => {
    const output = readDesktopMonitors();
    const match = /^Monitors:\s+(\d+)$/m.exec(output);
    assert.ok(match, 'RandR did not return monitor topology');
    const regions = [...output.matchAll(/(\d+)\/\d+x(\d+)\/\d+([+-]\d+)([+-]\d+)/g)]
      .map(row => row.slice(1).map(Number))
      .map(([w,h,x,y]) => ({w,h,x,y}));
    assert.equal(regions.length, Number(match[1]), 'RandR topology is incomplete');
    return regions;
  };
  const readMonitorCount = () => readMonitors().length;
  let initialManager;
  await eventually(() => {
    try { initialManager = readWindowManager(); } catch { return false; }
    return /^\d+$/.test(initialManager);
  }, 'managed desktop did not start its window manager before the browser check', 25000);
  const capture = async (target, name) => {
    const dir = process.env.WAAS_TEST_SCREENSHOT_DIR;
    if (dir) await target.screenshot({path:join(dir, name + '.png')});
  };
  const displayState = () => child.evaluate(() => ({
    viewport: [innerWidth, innerHeight], decoded: window.__waasDecode, frames: window.__waasDecodeCount,
  }));
  const verifyResize = async () => {
    let resizeError;
    const before = await displayState();
    // A real resize changes the decoded source display, not only CSS. These
    // two sizes also keep the test independent of the browser's starting size.
    for (const [width, height] of [[960, 680], [1096, 750]]) {
      await page.setViewportSize({width, height});
      try {
        await child.waitForFunction(previous => window.__waasDecode?.some((n,i) => n !== previous[i]) &&
          window.__waasDecode.every((n,i) => n > 0 && n <= [1920,1080][i]), before.decoded,
          {timeout:26000,polling:150});
        resizeError = undefined;
        break;
      } catch (error) { resizeError = error; }
    }
    if (resizeError) {
      console.log('Auto-resize was not confirmed:', {before, after: await displayState(), monitors:readMonitors()});
      throw resizeError;
    }
    await eventually(() => readMonitorCount() === 1, 'auto-resize must retain the primary monitor');
    assert.equal(readWindowManager(), initialManager, 'auto-resize replaced the desktop window manager');
    console.log('The real workspace changed its decoded source resolution after the browser resized.');
    await capture(page, 'managed-selkies-auto-resized');
  };
  if (mode === 'auto') return verifyResize();
  // Exercise the product's actual dashboard, rather than copying the
  // credential into a synthetic iframe. Playwright's context event remains
  // observable after the pinned dashboard severs the popup's opener.
  const sandbox = await (await child.frameElement()).getAttribute('sandbox');
  assert.ok(sandbox?.split(/\s+/).includes('allow-popups'), 'managed dual viewer did not allow its popup');
  assert.ok(!sandbox.split(/\s+/).includes('allow-popups-to-escape-sandbox'),
    'the second view must inherit the existing sandbox');
  const primary = new URL(child.url());
  let add = child.getByRole('button', {name:/^(Add a second screen|Add Screen \+)$/}).filter({visible:true});
  const toolbox = child.getByRole('button', {name:'Menu', exact:true}).filter({visible:true});
  const showBar = child.getByRole('button', {name:'Show toolbar', exact:true}).filter({visible:true});
  const sidebarDisplay = child.locator('aside.sidebar.is-open')
    .locator('button[aria-controls="screen-settings-content"]').filter({visible:true});
  const sidebar = child.locator('aside.sidebar');
  const available = add.or(toolbox).or(sidebarDisplay);
  assert.equal(readMonitorCount(), 1, 'dual test starts with one active remote monitor');
  // Default is a closed sidebar. Toolbar and edge layouts expose a
  // toolbox or direct action after their native reveal control opens.
  if (await sidebar.count() && !await sidebarDisplay.count() && await showBar.count()) {
    await showBar.first().click({timeout:12000});
    await sidebarDisplay.first().waitFor({state:'visible', timeout:12000});
  }
  for (let attempt = 0; attempt < 2 && !await available.count(); attempt++) {
    await showBar.first().click({timeout:12000});
    await available.first().waitFor({state:'visible', timeout:1200}).catch(() => undefined);
  }
  if (await sidebarDisplay.count() && !await add.count()) {
    if (await sidebarDisplay.first().getAttribute('aria-expanded') !== 'true') {
      await sidebarDisplay.first().click({timeout:12000});
    }
    await add.first().waitFor({state:'visible', timeout:12000});
  } else if (!await add.count()) {
    await toolbox.first().click({timeout:12000});
    add = child.getByRole('menuitem', {name:'Add a second screen', exact:true}).filter({visible:true});
  }
  await add.first().click({timeout:15000});
  console.log('Clicked the native dashboard’s Add Screen action.');
  const right = child.locator('.screen-placement-overlay').getByRole('button', {name:'►', exact:true});
  const [second] = await Promise.all([
    page.context().waitForEvent('page', {timeout:15000}),
    right.click({timeout:15000}),
  ]);
  console.log('The actual dashboard opened a second browser window.');
  try {
    await second.waitForURL(u => u.origin === primary.origin && u.pathname === primary.pathname &&
      /^#display2-right(?:&|$)/.test(u.hash) && u.search === '', {timeout:20000, waitUntil:'domcontentloaded'});
    let activeRegions;
    await eventually(() => {
      const current = readMonitors();
      if (current.length !== 2) return false;
      activeRegions = current;
      return true;
    }, 'RandR did not realize two remote monitors', 40000).catch(async error => {
      console.log('Second viewer state:', await second.evaluate(() => ({
        scripts: document.scripts.length,
        dashboard: Boolean(document.querySelector('.video-container')),
        policyReceived: Boolean(window.__waasLabPolicy),
        decoded: window.__waasDecode ?? null,
        frames: window.__waasDecodeCount ?? 0,
        viewport: [innerWidth, innerHeight],
      })).catch(() => undefined), 'Realized RandR:', readMonitors());
      throw error;
    });
    const [a,b] = activeRegions.sort((first, other) => first.x - other.x);
    assert.ok(a.x + a.w <= b.x, 'the right-hand display must be a non-overlapping region');
    console.log('The actual X server reported two non-overlapping monitor regions:', activeRegions);
    await second.waitForFunction(() => window.__waasDecode?.every((n,i) => n > 0 && n <= [1920,1080][i]),
      undefined, {timeout:50000,polling:150});
    assert.equal(readMonitorCount(), 2, 'one native monitor disappeared before the input test');
    assert.equal(readWindowManager(), initialManager, 'adding the second monitor replaced the desktop window manager');
    console.log('The actual Selkies menu opened a second viewer; both remote monitors were realized in RandR.');
    await capture(page, 'managed-selkies-two-displays-primary');
    await capture(second, 'managed-selkies-two-displays-secondary');
    const hideBar = child.getByRole('button', {name:'Hide toolbar', exact:true}).filter({visible:true});
    if (await sidebarDisplay.count() && await hideBar.count()) await hideBar.first().click({timeout:12000});
    assert.equal(typeof startRegionProbe, 'function', 'independent display input needs real X11 probes');
    const probes = [];
    try {
      const firstProbe = startRegionProbe(a, 'k');
      probes.push(firstProbe);
      const secondProbe = startRegionProbe(b, 'm');
      probes.push(secondProbe);
      for (const [browserPage, viewer, region, probe, key] of [[page, child, a, firstProbe, 'k'], [second, second, b, secondProbe, 'm']]) {
        await eventually(() => /^ready$/m.test(probe.read()), 'X11 monitor probe not ready', 12000);
        await browserPage.bringToFront();
        const input = viewer.locator('#overlayInput');
        await input.click({timeout:15000});
        // The X11 control window sets real input focus on ButtonPress. A
        // browser key sent before that event arrives can go to the old focus.
        await eventually(() => /^pointer-root \d+ \d+$/m.test(probe.read()),
          `live monitor ${key} did not receive browser pointer`, 15000);
        const coords = /^pointer-root (\d+) (\d+)$/m.exec(probe.read());
        assert.ok(coords, 'live monitor did not receive the browser pointer');
        const [, x, y] = coords.map(Number);
        assert.ok(x >= region.x && x < region.x + region.w && y >= region.y && y < region.y + region.h,
          'browser input was not mapped to the intended RandR monitor');
        assert.ok(await input.evaluate(el => document.activeElement === el), 'browser viewer did not take keyboard focus');
        await browserPage.keyboard.press(key);
        await eventually(() => new RegExp(`^keyboard-key ${key}$`, 'm').test(probe.read()),
          `live monitor ${key} did not receive its own test key`, 15000);
        console.log('Verified input in monitor region:', {x,y,key});
      }
      console.log('Both browser windows sent the correct, independent pointer and key events to Xvnc.');
      await page.bringToFront();
      await capture(page, 'managed-selkies-dual-primary');
      await second.bringToFront();
      await capture(second, 'managed-selkies-dual-secondary');
    } finally {
      for (const probe of probes) probe.stop();
    }
  } finally {
    await second.close();
    await page.bringToFront();
  }
  await eventually(() => readMonitorCount() === 1, 'closing the second viewer did not restore one native monitor',35000);
  assert.equal(readWindowManager(), initialManager, 'closing the second monitor replaced the desktop window manager');
  console.log('Closing the second viewer restored one monitor without restarting the desktop window manager.');
  await verifyResize();
}

module.exports = { verifyManagedDisplayMode };
