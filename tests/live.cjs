// Run with Playwright available on NODE_PATH and the installed binary on PATH.
const { chromium } = require("playwright"),
  { spawn, execFileSync, execFile } = require("node:child_process"),
  assert = require("node:assert/strict"),
  { once } = require("node:events");
const start = spawn("showtime", ["start", "--lang=es", "Cache"]);
const ready = once(start.stdout, "data");
let browser, id;
async function run() {
  const [out] = await ready;
  const info = JSON.parse(out);
  id = String(info.id);
  const cmd = (c, input) =>
    JSON.parse(
      execFileSync("showtime", [c, id], {
        input,
        stdio: ["pipe", "pipe", "pipe"],
      }),
    );
  const take = () =>
    require("node:util")
      .promisify(execFile)("showtime", ["take", id])
      .then((r) => JSON.parse(r.stdout));
  function emit({ rid, beat, epoch, lease }, part, ops) {
    return cmd(
      "emit",
      JSON.stringify({ v: 1, rid, epoch, beat, lease, part, ops }) + "\n",
    );
  }
  browser = await chromium.launch({ channel: "chrome" });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 880 },
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(4000);
  page.on("pageerror", (e) => console.error(e));
  console.log(browser.version());
  const parkedStart = take();
  const response = await page.goto(info.url);
  assert.equal(
    (await response.request().redirectedFrom().response()).status(),
    303,
  );
  assert.equal(page.url(), new URL("/", info.url).href);
  assert.equal(await page.locator("#pair,#pin,dialog").count(), 0);
  assert(await page.isVisible("#waiting"));
  const [cookie] = await ctx.cookies();
  assert(cookie.httpOnly && cookie.sameSite === "Strict");
  const fresh = await browser.newContext();
  assert.equal((await fresh.request.get(info.url)).status(), 403);
  await fresh.close();
  let j = await parkedStart;
  assert.equal(j.action.kind, "start");
  await page.reload();
  await page.waitForFunction(() => busy);
  assert.equal(cmd("status").events, 2);
  let put = (s) => ["put", "source", "box", 1, 2, 3, 2, s, "blue"],
    pause = ["pause", "Qué pasa si cambia el original?", "refresh"];
  let wait = () => page.waitForFunction(() => !busy && !active && !pending);
  let hash = () => page.evaluate(() => JSON.stringify([...scenes.get(seen)]));
  const comparison = "staging -> main (a > b)";
  assert.throws(
    () => emit(j, 0, [put("<script>alert(1)</script>")]),
    /put label/,
  );
  emit(j, 0, [put(comparison)]);
  await page.waitForSelector("[data-id=source]");
  emit(j, 1, [
    ["put", "copy", "box", 8, 2, 3, 2, "Copia local", "amber"],
    ["link", "read", "source", "copy", "solid"],
    [
      "say",
      "note",
      "copy",
      "below",
      "La copia evita otro viaje. a < b => b > a",
    ],
    pause,
  ]);
  await wait();
  assert.equal(await page.textContent("[data-id=source]"), comparison);
  assert.match(await page.textContent(".note, #rail p"), /a < b => b > a/);
  assert.equal(
    await page.locator("[data-id=source] *, .note *, #rail p *").count(),
    0,
  );
  assert(await page.isHidden("#waiting"));
  assert(await page.isHidden("#home"));
  assert(await page.isEnabled("#next"));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 880 });
    for (const mode of ["dark", "light"]) {
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.waitForTimeout(260);
      if (process.env.SHOWTIME_SHOTS)
        await page.screenshot({
          path: process.env.SHOWTIME_SHOTS + "/" + mode + "-" + width + ".png",
        });
      await page.click("#theme");
    }
  }
  await page.setViewportSize({ width: 1440, height: 880 });
  let root = await hash();
  await page.focus("#next");
  await page.keyboard.press("Enter");
  j = await take();
  assert.equal(j.action.kind, "next");
  emit(j, 0, [put("Complete"), ["end", ["Learn more", "Try again"]]]);
  await wait();
  await page.focus("#back");
  await page.keyboard.press("Enter");
  assert.equal(await hash(), root);
  await page.click("#next");
  assert.equal(
    await page.evaluate(() => paper.textContent.includes("Complete")),
    true,
  );
  await page.click("#topics button:first-child");
  j = await take();
  emit(j, 0, [put("Original"), pause]);
  await wait();
  root = await hash();

  assert.equal(
    await page.evaluate(
      async () =>
        (await fetch("/v1/actions", { method: "POST", body: "{}" })).status,
    ),
    403,
  );
  assert.equal(
    (
      await page.request.post(new URL("/v1/actions", info.url).href, {
        headers: { Origin: "https://example.org" },
        data: {},
      })
    ).status(),
    403,
  );
  await page.route(
    "**/v1/actions",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await page.fill("#question", "retry this");
  await page.press("#question", "Enter");
  await page.waitForSelector("#retry");
  let before = cmd("status").events;
  await page.click("#retry");
  await page.waitForFunction(() => !pending);
  assert.equal(cmd("status").events, before);
  let retryJob = await take();
  assert.equal(retryJob.action.text, "retry this");
  emit(retryJob, 0, [put("retry"), pause]);
  await wait();
  await page.click("#home");
  assert.equal(
    await page.evaluate(() => paper.textContent.includes("Complete")),
    true,
  );
  await page.click("#more");
  await page.selectOption("#branches", { index: 2 });

  await page.click("#more");
  for (let width of [390, 1440, 720]) {
    await page.setViewportSize({ width, height: 820 });
    await page.waitForTimeout(90);
    const visible = await page.evaluate(() => {
      const caption =
        document.querySelector(".note") || document.querySelector("#rail p");
      const r = caption.getBoundingClientRect();
      return (
        caption.textContent.includes("La copia evita otro viaje.") &&
        r.width > 0 &&
        r.left >= 0 &&
        r.right <= innerWidth &&
        r.bottom <= innerHeight &&
        +getComputedStyle(caption).opacity > 0
      );
    });
    assert.equal(visible, true);
    console.log(
      width,
      await page.evaluate(() =>
        [...document.querySelectorAll(".label")].map((e) => [
          e.textContent,
          e.scrollWidth <= e.clientWidth + 1 &&
            e.scrollHeight <= e.clientHeight + 1 &&
            e.getBoundingClientRect().left >= 0 &&
            e.getBoundingClientRect().right <= innerWidth,
        ]),
      ),
    );
  }
  await page.setViewportSize({ width: 1440, height: 880 });
  await page.click("#next");
  j = await take();
  emit(j, 0, [put("Reading")]);
  await page.waitForFunction(
    () => !active && paper.textContent.includes("Reading"),
  );
  let times = [];
  for (let i = 0; i < 20; i++) {
    let value = "v" + Math.floor(Math.random() * 1000000);
    let old = j,
      part = 1;
    if (i) {
      await page.click("#next");
      old = await take();
      emit(old, 0, [put("Reading")]);
      await page.waitForFunction(
        () => !active && paper.textContent.includes("Reading"),
      );
    }
    emit(old, part, [put("STOP")]);
    await page.waitForFunction(
      () => active && paper.textContent.includes("STOP"),
    );
    let parked = take();
    if (i === 0) {
      await page.evaluate(() => (window.tick = performance.now()));
      await page.fill("#question", value);
      assert(await page.evaluate(() => paused && !!active));
      await page.evaluate(() => (window.freezeTime = performance.now() - tick));
      await page.press("#question", "Enter");
      await page.waitForFunction(() => !pending);
      await page.evaluate(() => (window.receipt = performance.now() - tick));
    } else
      await page.evaluate((value) => {
        q.value = value;
        window.tick = performance.now();
        let promise = submit("ask", value);
        window.freezeTime = performance.now() - tick;
        promise.then(() => (window.receipt = performance.now() - tick));
      }, value);
    j = await parked;
    assert.equal(j.action.text, value);
    assert.equal(j.scene.source[7], "Reading");
    let claim = await page.evaluate(() => performance.now() - tick);
    assert.throws(() => emit(old, 2, [put("STALE")]));
    emit(j, 0, [put(j.action.text)]);
    await page.waitForFunction(
      (value) => paper.textContent.includes(value),
      value,
    );
    let row = await page.evaluate(async () => {
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      return [freezeTime, receipt, performance.now() - tick];
    });
    emit(j, 1, [pause]);
    await wait();
    times.push([
      ...row,
      claim,
      await page.evaluate(() => performance.now() - tick),
    ]);
  }
  console.log(
    "freeze receipt paint claim finish",
    ...[0.5, 0.95].map((k) =>
      times[0].map(
        (_, i) =>
          times.map((r) => r[i]).sort((a, b) => a - b)[
            Math.ceil(k * times.length) - 1
          ],
      ),
    ),
  );
  assert(await page.isVisible("#home"));
  let branch = await hash();
  let count = cmd("status").events;
  await page.click("#back");
  await page.click("#forward");
  assert.equal(await hash(), branch);
  assert.equal(count, cmd("status").events);
  await page.click("#next");
  j = await take();
  assert.equal(
    j.scene.source[7],
    JSON.parse(branch).find((a) => a[0] === "source")[1][7],
  );
  emit(j, 0, [put("Deeper"), ["end", ["Try again", "Why?"]]]);
  await wait();
  let final = await hash();
  let other = await page.context().newPage();
  await other.goto(page.url());

  await other.waitForFunction(
    () => paper.textContent.includes("Deeper") && !busy,
  );
  assert.equal(
    await page.evaluate(
      async () =>
        (
          await fetch("/v1/actions", {
            method: "POST",
            headers: { "X-Writer": writer },
            body: "{}",
          })
        ).status,
    ),
    403,
  );
  await other.close();
  await page.reload();

  await page.waitForFunction(
    () => paper.textContent.includes("Deeper") && !busy,
  );
  assert.equal(await hash(), final);
  await page.click("#home");
  await page.waitForFunction(() => paper.textContent.includes("Complete"));
  await page.click("#topics button:first-child");
  j = await take();
  assert.equal(j.action.kind, "ask");
  emit(j, 0, [put("Returned"), pause]);
  await wait();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.click("#next");
  j = await take();
  for (let i = 0; i < 6; i++)
    emit(
      j,
      i,
      Array.from({ length: i === 5 ? 4 : 8 }, (_, k) => [
        "put",
        "n" + (8 * i + k),
        "box",
        k * 1.5,
        i,
        1,
        1,
        "N",
        "ink",
      ]),
    );
  emit(j, 6, [["end", ["More", "Why?"]]]);
  await wait();
  console.log(
    "frame work",
    await page.evaluate(async () => {
      let samples = [];
      for (let i = 0; i < 40; i++) {
        await new Promise(requestAnimationFrame);
        let t = performance.now();
        render(seen);
        paper.getBoundingClientRect();
        samples.push(performance.now() - t);
      }
      return [
        scenes.get(seen).size,
        samples.sort((a, b) => a - b)[37],
        paper.getAnimations({ subtree: true }).length,
      ];
    }),
  );
  await page.click("#topics button:first-child");
  j = await take();
  assert.equal(j.action.text, "More");
  emit(j, 0, [["end", ["One", "Two"]]]);
  await wait();
  await page.evaluate(() => {
    window.staleFrames = 0;
    new MutationObserver(() => {
      if (
        paper.textContent.includes("LATE") &&
        window.blockedEpoch &&
        epoch >= window.blockedEpoch
      )
        window.staleFrames++;
    }).observe(paper, { childList: true, subtree: true });
  });
  let stale = 0;
  for (let i = 0; i < 100; i++) {
    await page.evaluate((i) => {
      window.blockedEpoch = null;
      return submit("ask", "race " + i);
    }, i);
    let job = await take();
    if (i % 2 === 0) emit(job, 0, [put("LATE"), pause]);
    await page.evaluate((i) => {
      window.blockedEpoch = epoch + 1;
      return submit("ask", "replace " + i);
    }, i);
    if (i % 2) assert.throws(() => emit(job, 0, [put("LATE"), pause]));
    job = await take();
    emit(job, 0, [put("OK " + i), pause]);
    await wait();
    if (await page.evaluate(() => paper.textContent.includes("LATE"))) stale++;
  }
  assert.equal(await page.evaluate(() => window.staleFrames), 0);
  assert.equal(stale, 0);
  console.log("pass", stale);
}
run()
  .catch((e) => {
    console.error(e.message, e.stack?.split("\n").slice(-3));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (browser) await browser.close();
    if (id) execFileSync("showtime", ["stop", id]);
    else start.kill();
  });
