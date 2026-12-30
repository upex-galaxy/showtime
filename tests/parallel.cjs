// Run with the installed binary and Google Chrome, like live.cjs.
const { chromium } = require("playwright");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { existsSync, mkdtempSync, rmdirSync } = require("node:fs");
const { join } = require("node:path");
const { homedir, tmpdir } = require("node:os");
const assert = require("node:assert/strict");

const command = (name, id, input) =>
  JSON.parse(
    execFileSync("showtime", [name, String(id)], { input, stdio: "pipe" }),
  );
async function dockTest(page, width) {
  const rect = () => page.locator("#dock").boundingBox();
  const edge = () => page.getAttribute("#dock", "data-edge");
  async function drag(handle, dx, dy) {
    const r = await page.locator(handle).boundingBox();
    const x = r.x + r.width / 2,
      y = r.y + r.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 12 });
    await page.mouse.up();
  }
  const before = await rect();
  await drag("#size", -24, -70);
  const after = await rect();
  assert(after.width < before.width && after.height > before.height);
  await drag("#move", 0, -290);
  assert.equal(await edge(), "free");
  const free = await rect();
  assert(free.y < after.y);
  await page.reload();
  await page.waitForSelector(".label");
  assert.deepEqual(await rect(), free);
  const node = await page.locator(".label").boundingBox();
  assert(
    node.y + node.height <= free.y ||
      node.y >= free.y + free.height ||
      node.x + node.width <= free.x ||
      node.x >= free.x + free.width,
  );
  await page.click("#more");
  await page.selectOption("#position", "reset");
  assert.deepEqual(await rect(), before);
  await page.reload();
  await page.waitForSelector(".label");
  assert.deepEqual(await rect(), before);
  await drag("#move", 0, -before.y + 65);
  assert.equal(await edge(), "top");
  for (const [key, side] of [
    ["Left", "left"],
    ["Right", "right"],
    ["Up", "top"],
    ["Down", "bottom"],
  ]) {
    await page.press("#move", "Arrow" + key);
    assert.equal(await edge(), side);
    const r = await rect();
    const canvas = await page.locator("main").boundingBox();
    assert(
      r.x + r.width <= canvas.x ||
        r.x >= canvas.x + canvas.width ||
        r.y + r.height <= canvas.y ||
        r.y >= canvas.y + canvas.height,
    );

    assert(
      r.x >= 0 && r.y >= 0 && r.x + r.width <= width && r.y + r.height <= 880,
    );
  }
  await page.press("#size", "ArrowDown");
  assert((await rect()).height > before.height);
  await page.click("#more");
  await page.click("#resetDock");
  assert.deepEqual(await rect(), before);
  await page.click(".label");
  assert(await page.isVisible("#target"));
  await page.click("#target");
}
async function group(browser, direct) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 880 },
  });
  ctx.setDefaultTimeout(5000);
  const sessions = ["Alpha", "Beta", "Gamma"].map((goal, i) => {
    const cwd = mkdtempSync(join(tmpdir(), "showtime-"));
    const child = spawn("showtime", ["start", "--lang", "es", goal], { cwd });
    return {
      goal,
      child,
      cwd,
      ready: once(child.stdout, "data"),
      exit: once(child, "exit"),
      width: i === 1 ? 390 : 1440,
    };
  });
  async function stop(s) {
    if (s.child.exitCode === null && s.child.signalCode === null) {
      if (s.id) command("stop", s.id);
      else s.child.kill();
    }
    await s.exit;
    if (s.dir) assert(!existsSync(s.dir));
  }
  async function round(s, step) {
    const { goal, id, page } = s;
    if (step) {
      assert(await page.isDisabled("#send"));
      await page.fill("#question", goal + step);
      assert(await page.isEnabled("#send"));
      await page.click("#send");
    }
    const {
      action,
      goal: received,
      v,
      rid,
      epoch,
      beat,
      lease,
    } = command("take", id);
    assert.equal(received, goal);
    assert.equal(action.kind, step ? "ask" : "start");
    if (step) assert.equal(action.text, goal + step);
    const label = goal + " step " + step;
    command(
      "emit",
      id,
      JSON.stringify({
        v,
        rid,
        epoch,
        beat,
        lease,
        part: 0,
        ops: [
          ["put", "node", "box", 2, 2, 3, 2, label, "blue"],
          ["pause", goal, "More"],
        ],
      }) + "\n",
    );
    await page.waitForSelector("#next:enabled");
    assert.equal(await page.innerText("#world"), label);
    assert.equal(await page.innerText("#prompt"), goal);
  }
  try {
    await Promise.all(
      sessions.map(async (s) => {
        const { id, port, url } = JSON.parse((await s.ready)[0]);
        s.id = id;
        s.dir = join(homedir(), ".showtime", String(id));
        assert(existsSync(join(s.dir, "events.sqlite")));
        assert(existsSync(join(s.dir, "worker")));
        const address = new URL(url);
        s.host = address.host;
        if (direct) address.host = "127.0.0.1:" + port;
        s.page = await ctx.newPage();
        await s.page.setViewportSize({ width: s.width, height: 880 });
        await s.page.goto(address.href);
        await s.page.waitForSelector("#question");
        assert.equal(await s.page.innerText("#next"), "Siguiente →");
      }),
    );
    for (const key of ["id", "host", "dir"])
      assert.equal(new Set(sessions.map((s) => s[key])).size, 3);
    const cookies = await ctx.cookies();
    assert.equal(new Set(cookies.map((c) => c.name)).size, 3);
    assert(
      cookies.every(
        (c) =>
          c.name.startsWith("showtime_s_") &&
          c.httpOnly &&
          c.sameSite === "Strict",
      ),
    );
    if (direct) assert(cookies.every((c) => c.domain === "127.0.0.1"));
    await Promise.all(sessions.map((s) => round(s, 0)));
    if (!direct) {
      for (const s of sessions.slice(0, 2)) {
        await dockTest(s.page, s.width);
        await s.page.click("#theme");
        await dockTest(s.page, s.width);
      }
    }
    await Promise.all(sessions.map((s) => round(s, 1)));
    await stop(sessions[1]);
    await Promise.all(
      [sessions[0], sessions[2]].map(async (s) => {
        await s.page.reload();
        await s.page.waitForSelector("#next:enabled");
        await round(s, 2);
      }),
    );
    console.log(
      direct ? "loopback" : "default",
      "three independent lessons, middle stopped, both survivors continued",
    );
  } finally {
    await ctx.close();
    await Promise.all(sessions.map(stop));
    for (const s of sessions) rmdirSync(s.cwd);
  }
}
(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    await group(browser, false);
    await group(browser, true);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
