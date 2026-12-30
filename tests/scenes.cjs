const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const put = (
  id,
  shape,
  x,
  y,
  w,
  h,
  label = "",
  tone = "ink",
  z = 1,
  options = {},
) => ["put", id, shape, x, y, w, h, label, tone, { z, ...options }];
const pause = ["pause", "What needs to pass before merge?", "Tests"];
const frame = [
  put(
    "pr",
    "window",
    0,
    0,
    12,
    7,
    "GitHub   /   studio   /   Pull requests   /   #84",
    "ink",
    0,
  ),
  put("title", "text", 0.5, 0.65, 7, 0.65, "Apply discount only once   #84"),
  put("status", "badge", 9.4, 0.72, 2, 0.52, "Open", "green"),
  put(
    "tabs",
    "tabs",
    0.45,
    1.6,
    11,
    0.62,
    "Checks | Conversation | Commits | Files changed",
  ),
];
const checks = [
  put("ci", "card", 0.5, 2.65, 4.2, 3.85, "", "ink", 1),
  put("workflow", "text", 0.85, 2.9, 3.5, 0.62, "GitHub Actions", "blue", 2),
  put("build", "pill", 1.05, 3.9, 3, 0.72, "✓   Build passed", "green", 2),
  ["clone", "test", "build", 0, 1.12, "× Test failed", "red"],
  put("file", "text", 5.2, 2.8, 6, 0.6, "cart.ts   ·   applyDiscount"),
  put(
    "before",
    "code",
    5.2,
    3.85,
    6.2,
    0.78,
    "−  total -= discount * 2",
    "red",
  ),
  put("after", "code", 5.2, 4.94, 6.2, 0.78, "+  total -= discount", "green"),
  pause,
];
const house = [
  put("walls", "panel", 2, 3, 6, 4, "", "amber", 0),
  put("roof", "poly", 1, 0, 8, 3, "", "red", 1, {
    points: [
      [0, 1],
      [0.5, 0],
      [1, 1],
    ],
  }),
  put("door", "card", 4.35, 4.5, 1.3, 2.5, "", "ink"),
  put("glass", "box", 2.55, 4, 1.2, 1.2, "", "blue"),
  put("cross", "path", 2.55, 4, 1.2, 1.2, "", "ink", 2, {
    points: [
      [0, 0.5],
      [1, 0.5],
      [0.5, 0.5],
      [0.5, 0],
      [0.5, 1],
    ],
  }),
  ["clone", "other", ["glass", "cross"], 3.7, 0],
  put("sun", "emoji", 9, 0, 2, 2, "☀️"),
  put("host", "person", 9, 4, 2, 3, "Ada", "blue", 1, { pose: "wave" }),
  put("lawn", "line", 0, 6, 12, 1, "", "green", 1, {
    points: [
      [0, 1],
      [1, 1],
    ],
  }),
  put("knob", "circle", 5.3, 5.9, 0.18, 0.18, "", "amber", 2),
  put("arch", "arc", 4.35, 3.6, 1.3, 0.9, "", "ink", 2, {
    points: [
      [0, 1],
      [0.5, 0],
      [1, 1],
    ],
  }),
  ["pause", "Which parts did we reuse?", "Windows"],
];
async function run() {
  const browser = await chromium.launch({ channel: "chrome" });
  const child = spawn("showtime", ["start", "Review"]);
  const exit = once(child, "exit");
  let id;
  try {
    const info = JSON.parse((await once(child.stdout, "data"))[0]);
    id = String(info.id);
    const cmd = (name, input) =>
      JSON.parse(execFileSync("showtime", [name, id], { input }));
    const page = await browser.newPage({
      viewport: { width: 1440, height: 880 },
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const shot = async (name) => {
      if (process.env.SHOWTIME_SHOTS)
        await page.screenshot({
          path: process.env.SHOWTIME_SHOTS + "/" + name + ".png",
        });
    };
    const state = (key) =>
      page.waitForSelector('#msg[data-state="' + key + '"]');
    await page.goto(info.url);
    await state("thinking");
    assert.equal(await page.getAttribute("html", "lang"), "en");
    await page.click("#language");
    assert.equal(await page.innerText("#next"), "Siguiente →");
    await page.click("#language");
    let job = cmd("take");
    function emit(part, ops) {
      const { v, rid, epoch, beat, lease } = job;
      cmd(
        "emit",
        JSON.stringify({ v, rid, epoch, beat, lease, part, ops }) + "\n",
      );
    }
    emit(0, frame);
    await state("drawing");
    emit(1, checks);
    await state("ready");
    assert.equal(await page.innerText("[data-id=test]"), "× Test failed");
    await page.waitForTimeout(300);
    await shot("pr-dark");
    await page.click("#theme");
    await shot("pr-light");
    await page.click("#next");
    job = cmd("take");
    emit(
      0,
      Object.keys(job.scene).map((id) => ["drop", id]),
    );
    emit(1, house);
    await state("ready");
    await page.waitForTimeout(250);
    await shot("house-light");
    await page.click("#theme");
    await shot("house-dark");
    await page.click("#back");
    await state("saved");
    await page.click("#forward");
    await page.reload();
    await state("ready");
    assert(await page.evaluate(() => scenes.get(seen).has("other_cross")));
    await page.click("#next");
    job = cmd("take");
    emit(
      0,
      Object.keys(job.scene).map((id) => ["drop", id]),
    );
    emit(
      1,
      ["database", "stack", "book", "doc", "terminal"]
        .map((shape, i) => put("item" + i, shape, i * 2.4, 1, 2, 2, shape))
        .concat([pause]),
    );
    await state("ready");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.click("#next");
    job = cmd("take");
    emit(
      0,
      Object.keys(job.scene).map((id) => ["drop", id]),
    );
    for (let i = 0; i < 4; i++)
      emit(
        i + 1,
        Array.from({ length: 24 }, (_, j) => {
          const n = i * 24 + j;
          return put(
            "n" + n,
            "badge",
            n % 12,
            Math.floor(n / 12),
            0.91,
            0.75,
            String(n),
            "blue",
          );
        }),
      );
    emit(5, [pause]);
    await state("ready");
    const p95 = await page.evaluate(async () => {
      const samples = [];
      for (let i = 0; i < 32; i++) {
        await new Promise(requestAnimationFrame);
        const start = performance.now();
        render(seen);
        paper.getBoundingClientRect();
        samples.push(performance.now() - start);
      }
      return samples.sort((a, b) => a - b)[30];
    });
    console.log("96 entities render + layout p95 ms", p95);
    assert.equal(await page.locator(".label").count(), 96);
    cmd("stop");
    id = null;
    await state("offline");
    assert.deepEqual(errors, []);
  } finally {
    if (id) execFileSync("showtime", ["stop", id]);
    else if (child.exitCode === null) child.kill();
    await exit;
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
