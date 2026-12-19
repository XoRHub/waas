// Shared test instrumentation for the pinned client, only on the private lab stream.
const assert = require('node:assert/strict');

async function installViewerInstrumentation(ctx) {
  await ctx.addInitScript(() => {
    window.addEventListener('message', (e) => {
      if (e.source === window && e.origin === window.location.origin &&
        e.data?.type === 'serverSettings') window.__waasLabPolicy = e.data.payload;
    });
    const isMedia = value => {
      try {
        const u = new URL(String(value));
        return u.host === location.host && u.pathname.endsWith('/api/websockets');
      } catch { return false; }
    };
    const NativeSocket = window.WebSocket;
    const probeSocketClose = socket => socket.addEventListener('close', event => {
      if (typeof window !== 'undefined') {
        (window.__waasLabCloseCodes ??= []).push(event.code);
      } else {
        self.postMessage({__waasLabCloseCode: event.code});
      }
    });
    window.WebSocket = class extends NativeSocket {
      constructor(url, ...args) {
        super(url, ...args);
        if (isMedia(url)) { window.__waasLabDirectSocket = this; probeSocketClose(this); }
      }
    };


    // Capture the codec and actual decoded dimensions, including when
    // the embedded client creates its VideoDecoder inside a blob worker.
    const probe = () => {
      if (typeof VideoDecoder === 'undefined') return;
      const Original = VideoDecoder;
      self.VideoDecoder = class extends Original {
        constructor(opts) {
          super({
            ...opts,
            output: (frame) => {
              if (typeof window !== 'undefined') {
                window.__waasDecode = [frame.codedWidth, frame.codedHeight];
                window.__waasDecodeCount = (window.__waasDecodeCount || 0) + 1;
              } else {
                self.postMessage({ __waasDecode: [frame.codedWidth, frame.codedHeight] });
              }
              opts.output(frame);
            },
          });
        }
        configure(cfg) {
          if (typeof window !== 'undefined') window.__waasCodec = cfg.codec;
          else self.postMessage({ __waasCodec: cfg.codec });
          super.configure(cfg);
        }
      };
    };
    probe();
    const OriginalBlob = window.Blob;
    window.Blob = class extends OriginalBlob {
      constructor(parts, options) {
        const prefix = `if(typeof WorkerGlobalScope !== 'undefined') { (${probe.toString()})(); `+
          `const Ws = self.WebSocket; self.WebSocket = class extends Ws { constructor(url,...args) { `+
          `super(url,...args); if (String(url).split('?')[0].endsWith('/api/websockets')) (${probeSocketClose.toString()})(this); }};}\n`;
        // Keep the upstream worker's actual blob and lifecycle. A wrapper
        // importing its URL later races the upstream's immediate revoke.
        super(options?.type?.includes('javascript') ? [prefix, ...parts] : parts, options);
      }
    };
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      postMessage(message, ...args) {
        if (message?.type === 'open' && isMedia(message.url)) window.__waasLabSocketWorker = this;
        return super.postMessage(message, ...args);
      }


      constructor(url, options) {
        super(url, options);
        this.addEventListener('message', (e) => {
          if (e.data?.__waasDecode) {
            window.__waasDecode = e.data.__waasDecode;
            window.__waasDecodeCount = (window.__waasDecodeCount || 0) + 1;
          }
          if (e.data?.__waasCodec) window.__waasCodec = e.data.__waasCodec;
          if (e.data?.__waasLabCloseCode) (window.__waasLabCloseCodes ??= []).push(e.data.__waasLabCloseCode);
        });
      }
    };
  });
}

const eventually = async (probe, label, timeout = 12000) => {
  const until = Date.now() + timeout;
  while (!await probe() && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(await probe(), label);
};
async function verifyViewerSettings({page, child, media, closed, logs, expectVideo}) {
  const expectedOff = [
    'second_screen', 'enable_resize', 'clipboard_enabled', 'clipboard_in_enabled',
    'clipboard_out_enabled', 'enable_binary_clipboard', 'audio_enabled',
    'microphone_enabled', 'webcam_enabled', 'enable_sharing', 'enable_collab',
    'printing_enabled', 'command_enabled', 'gamepad_enabled',
  ];
  await child.waitForFunction(() => !!window.__waasLabPolicy, undefined, {timeout: 20000, polling:100});
  const wrong = await child.evaluate(keys => keys.filter(key =>
    window.__waasLabPolicy?.[key]?.value !== false), expectedOff);
  assert.deepEqual(wrong, [], 'server announced an unexpected enabled or missing setting');
  assert.equal(await child.evaluate(() => window.__waasLabPolicy.enable_resize.locked), true,
    'the remote display size must be locked');
  assert.deepEqual(await child.evaluate(() => window.__waasLabPolicy.file_transfers?.value), [],
    'file transfers must be disabled');
  console.log('The actual streamer advertised clipboard, file transfers, audio, microphone, webcam, sharing, collaboration, printing, commands, gamepad and remote resize as disabled.');

  const before = await child.evaluate(() => innerWidth);
  await page.setViewportSize({width:1024,height:690});
  await child.waitForFunction((initial) => innerWidth !== initial, before, {timeout:20000, polling:100});
  if (expectVideo) assert.deepEqual(await child.evaluate(() => window.__waasDecode), [1920,1080],
    'browser resize changed the source stream');

  console.log('The browser accommodated a smaller viewport; the streamer kept its remote size locked.');
  // Count the pinned streamer's policy denials after ordinary read
  // and write requests on the existing authenticated lab socket.
  if (logs) {
    const patterns = [/Rejecting clipboard write: inbound clipboard disabled/g,
      /Rejecting clipboard read: outbound clipboard disabled/g];
    const initial = patterns.map(pattern => (logs().match(pattern) || []).length);
    await child.evaluate(() => {
      const w = window.__waasLabSocketWorker, d = window.__waasLabDirectSocket;
      const send = data => {
        if (w) w.postMessage({type:'send',data});
        else if (d?.readyState === WebSocket.OPEN) d.send(data);
        else throw new Error('test media transport not available');
      };
      send('cw,' + btoa('private-lab-clipboard-probe'));
      send('cr');
    });
    await eventually(() => {
      const current = logs();
      return patterns.every((pattern,i) => (current.match(pattern) || []).length > initial[i]);
    }, 'the actual streamer did not log both clipboard policy denials', 15000);
    console.log('The actual streamer rejected both clipboard write and read requests.');
  }
  // Observe the actual secondary-display rejection on the same
  // authorized lab session, not just a disabled dashboard button.
  const primary = new URL(child.url());
  const secret = new URLSearchParams(primary.hash.slice(1)).get('token');
  assert.ok(secret, 'missing fragment credential on the authorized viewer');
  primary.hash = 'display2-right&token=' + encodeURIComponent(secret);
  // Preserve the portal's top-level site so the viewer retains its
  // path-scoped SameSite session cookie under its normal embedding.
  await page.evaluate((href) => {
    const second = document.createElement('iframe');
    second.id = 'waas-lab-second-display';
    second.name = 'waas-lab-secondary';
    second.src = href;
    second.sandbox = 'allow-scripts allow-same-origin';
    second.style.cssText = 'position:fixed;inset:30px;width:620px;height:370px;z-index:2147483647';
    document.body.append(second);
  }, primary.href);
  try {
    await page.frameLocator('#waas-lab-second-display')
      .getByText(/(?:A second display is not available|Second screens are disabled)/i)
      .waitFor({state:'visible', timeout: 12500});
  } catch (error) {
    const secondFrame = page.frames().find(frame => frame.name() === 'waas-lab-secondary');
    if (secondFrame) {
      const info = await secondFrame.evaluate(() => ({
        status: document.querySelector('#status-display')?.textContent?.trim()?.slice(0,200),
        title: document.title,
        hasSettings: !!window.__waasLabPolicy,
      })).catch(() => undefined);
      if (info) console.log('Secondary display diagnostics:', info);
    }
    throw error;
  } finally {
    await page.evaluate(() => document.querySelector('#waas-lab-second-display')?.remove());
  }
  assert.ok(!closed.has(media), 'refusing the second display closed the primary display');
  console.log('A second remote display was refused without closing the primary display.');
  // The WaaS overlay requests fullscreen on the portal itself, not
  // on the cross-origin viewer. Exercise that browser path.
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.id = 'waas-lab-fullscreen';
    button.textContent = 'Lab fullscreen check';
    button.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483647';
    button.onclick = () => document.documentElement.requestFullscreen().catch(e => {
      window.__waasLabFullscreenError = e.name + ': ' + e.message;
    });
    document.body.append(button);
  });
  await page.locator('#waas-lab-fullscreen').click();
  await page.waitForFunction(() => !!document.fullscreenElement || !!window.__waasLabFullscreenError,
    undefined, {timeout: 8000, polling:100});
  assert.equal(await page.evaluate(() => window.__waasLabFullscreenError), undefined, 'browser fullscreen request');
  await page.evaluate(async () => {await document.exitFullscreen(); document.querySelector('#waas-lab-fullscreen')?.remove();});
  assert.ok(!closed.has(media), 'fullscreen interrupted the stream');
  console.log('The portal entered and exited browser fullscreen without closing the stream.');
}

// Live fixture for opt-in directional text clipboard, isolated from the
// host clipboard. Read and seed the temporary X display's native selection.
async function verifyDirectionalClipboard({child, media, mode, logs, readDesktop, seedDesktop}) {
  const copy = mode === 'true' || mode === 'out';
  const paste = mode === 'true' || mode === 'in';
  await child.waitForFunction(() => !!window.__waasLabPolicy, undefined, {timeout: 20000, polling:100});
  assert.deepEqual(await child.evaluate(() => [
    window.__waasLabPolicy.clipboard_out_enabled.value,
    window.__waasLabPolicy.clipboard_in_enabled.value,
    window.__waasLabPolicy.enable_binary_clipboard.value,
    window.__waasLabPolicy.clipboard_seamless.value,
  ]), [copy, paste, false, false]);
  const seeded = 'private-lab-desktop-clipboard';
  const inserted = 'private-lab-browser-clipboard';
  seedDesktop(seeded);
  const state = {tagged: false, contents: []};
  media.on('framereceived', ({payload}) => {
    if (typeof payload !== 'string') return;
    if (payload === 'clipboard_reply,cr') state.tagged = true;
    if (state.tagged && payload.startsWith('clipboard,')) {
      state.contents.push(Buffer.from(payload.slice('clipboard,'.length), 'base64').toString('utf8'));
      state.tagged = false;
    }
  });
  const deniedRead = /Rejecting clipboard read: outbound clipboard disabled/g;
  const deniedWrite = /Rejecting clipboard write: inbound clipboard disabled/g;
  const count = pattern => (logs().match(pattern) || []).length;
  const reads = count(deniedRead), writes = count(deniedWrite);
  const send = async payload => child.evaluate(data => {
    const w=window.__waasLabSocketWorker,d=window.__waasLabDirectSocket;
    if (w) w.postMessage({type:'send',data});
    else if (d?.readyState===WebSocket.OPEN) d.send(data);
    else throw new Error('test media transport not available');
  }, payload);
  // Read before changing the desktop's clipboard, so the two assertions
  // have independent, unambiguous markers.
  await send('cr');
  if (copy) await eventually(() => state.contents.includes(seeded), 'allowed read did not return the desktop selection');
  else await eventually(() => count(deniedRead) > reads, 'prohibited read was not rejected');
  await send('cw,' + Buffer.from(inserted).toString('base64'));
  if (!paste) await eventually(() => count(deniedWrite) > writes, 'prohibited write was not rejected');
  const expected = paste ? inserted : seeded;
  await eventually(() => {
    try { return readDesktop() === expected; } catch { return false; }
  }, 'the temporary X11 clipboard did not match the allowed write direction');
  console.log('Verified actual clipboard policy:', {copyFromDesktop:copy, pasteIntoDesktop:paste});
}

module.exports = {installViewerInstrumentation, verifyViewerSettings, verifyDirectionalClipboard};
