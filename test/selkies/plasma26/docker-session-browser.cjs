const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require(
  process.env.WAAS_TEST_PLAYWRIGHT_MODULE || "playwright",
);
const { installViewerInstrumentation } = require("../viewer-settings.cjs");
const name = process.env.WAAS_DOCKER_SMOKE_CONTAINER;
assert.match(name, /^waas-kwin-docker-[a-z0-9]+-[a-zA-Z0-9]+$/);
const seconds = Number(process.env.WAAS_STACK_SOAK_SECONDS || 90);
assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 1500);
const port = Number(process.env.WAAS_DOCKER_SMOKE_PORT);
assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
const report = (event, details = {}) =>
  console.log(JSON.stringify({ event, ...details }));
function outputs() {
  const command =
    'plasma=$(pgrep -u 1000 -xo plasmashell); while IFS= read -r -d "" s; do case "$s" in WAYLAND_DISPLAY=*|XDG_RUNTIME_DIR=*) export "$s";; esac; done < "/proc/$plasma/environ"; wayland-info';
  const result = execFileSync(
    "docker",
    ["exec", name, "bash", "-ec", command],
    { encoding: "utf8", timeout: 10000 },
  );
  return [
    ...result.matchAll(
      /logical_x: (-?\d+), logical_y: (-?\d+)\s+logical_width: (\d+), logical_height: (\d+)/g,
    ),
  ]
    .map((m) => m.slice(1).map(Number))
    .sort((a, b) => a[0] - b[0]);
}
async function waitFor(fn, msg, timeout = 60000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = await fn();
    if (result) return result;
    await delay(250);
  }
  assert.fail(msg);
}
async function decoded(page, width, height) {
  await page.waitForFunction(
    ([w, h]) =>
      /^avc1\./i.test(window.__waasCodec || "") &&
      window.__waasDecode?.join("x") === `${w}x${h}`,
    [width, height],
    { timeout: 90000 },
  );
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WAAS_TEST_CHROME,
    args: ["--no-proxy-server", "--disable-dev-shm-usage"],
  });
  try {
    const context = await browser.newContext({
      locale: "en-US",
      deviceScaleFactor: 2,
      viewport: { width: 960, height: 540 },
      httpCredentials: {
        username: "qa",
        password: readFileSync(
          process.env.WAAS_DOCKER_SMOKE_PASSWORD,
          "utf8",
        ).trim(),
      },
    });
    await installViewerInstrumentation(context);
    const primary = await context.newPage();
    let primaryClosed = false;
    primary.on("websocket", (socket) => {
      if (new URL(socket.url()).pathname.endsWith("/api/websockets"))
        socket.on("close", () => (primaryClosed = true));
    });
    await primary.goto(`http://127.0.0.1:${port}/`, {
      waitUntil: "domcontentloaded",
    });
    await decoded(primary, 1920, 1080);
    const policy = await primary.evaluate(() => {
      const settings = window.__waasLabPolicy || {};
      return {
        macOption: settings.mac_option_as_alt?.value,
        keysOnly: settings.keyboard_keys_only?.value,
        minSide: settings.resize_min_short_side?.value,
      };
    });
    assert.equal(policy.macOption, true);
    assert.equal(policy.keysOnly, false);
    assert.equal(policy.minSide, 720);
    report("Selkies 2.3.1 client settings received", policy);
    if (!(await primary.locator("aside.sidebar.is-open").count()))
      await primary.locator(".toggle-handle").click();
    const settings = primary.getByRole("button", {
      name: "Screen Settings",
      exact: true,
    });
    if ((await settings.getAttribute("aria-expanded")) === "false")
      await settings.click();
    for (let i = 0; i < 2; i++) {
      await primary
        .getByRole("button", { name: /^(Add a second screen|Add Screen \+)$/ })
        .filter({ visible: true })
        .click();
      const [secondary] = await Promise.all([
        context.waitForEvent("page"),
        primary
          .locator(".screen-placement-overlay")
          .getByRole("button", { name: "►", exact: true })
          .click(),
      ]);
      await secondary.setViewportSize({ width: 960, height: 540 });
      await decoded(secondary, 1920, 1080);
      let secondaryClosed = false;
      await secondary.evaluate(() => {
        window.__waasLabCloseCodes ??= [];
      });
      secondary.on("websocket", (socket) => {
        if (new URL(socket.url()).pathname.endsWith("/api/websockets"))
          socket.on("close", () => (secondaryClosed = true));
      });
      const initial = await waitFor(() => {
        const o = outputs();
        return o.length === 2 && o[0][0] + o[0][2] === o[1][0] && o;
      }, "Expected two adjacent Plasma outputs");
      report("two Full HD streams", { outputs: initial });
      await secondary.setViewportSize({ width: 800, height: 450 });
      await decoded(secondary, 1600, 900);
      await waitFor(() => {
        const o = outputs();
        return (
          o.length === 2 &&
          o[0].join() === initial[0].join() &&
          o[1][2] * 6 === initial[1][2] * 5 &&
          o[1][3] * 6 === initial[1][3] * 5
        );
      }, "Expected independent native resize");
      await secondary.setViewportSize({ width: 960, height: 540 });
      await decoded(secondary, 1920, 1080);
      await waitFor(
        () => JSON.stringify(outputs()) === JSON.stringify(initial),
        "Expected restored native output sizes",
      );
      report("second resized and restored independently");
      for (let elapsed = 0; elapsed < (i ? 3 : seconds); elapsed++) {
        assert.equal(primaryClosed, false, "Primary stream closed");
        assert.equal(secondaryClosed, false, "Secondary stream closed");
        assert.deepEqual(
          await secondary.evaluate(() => window.__waasLabCloseCodes ?? []),
          [],
        );
        assert.equal(
          await secondary.evaluate(() => window.__waasDecode?.join("x")),
          "1920x1080",
        );
        assert.equal(
          await primary.evaluate(() => window.__waasDecode?.join("x")),
          "1920x1080",
        );
        await delay(1000);
      }
      await secondary.close();
      await waitFor(
        () => outputs().length === 1,
        "Secondary output did not disappear",
      );
      assert.equal(primaryClosed, false, "Closing second interrupted primary");
      report("secondary closed; primary stable", { iteration: i + 1 });
    }
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
