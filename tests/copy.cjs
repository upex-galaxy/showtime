// Run with Playwright and Google Chrome, and the built binary on PATH.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");

async function main() {
  const child = spawn("showtime", ["start", "Commands"]);
  let browser, id;
  try {
    const info = JSON.parse((await once(child.stdout, "data"))[0]);
    id = info.id;
    const run = (args, input) =>
      JSON.parse(execFileSync("showtime", args, { input, stdio: "pipe" }));

    browser = await chromium.launch({ channel: "chrome" });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(info.url);
    await page.waitForSelector("#question");
    const { v, rid, epoch, beat, lease } = run(["take", id]);
    const put = (node, shape, x, y, w, h, label, options = {}) => [
      "put",
      node,
      shape,
      x,
      y,
      w,
      h,
      label,
      "ink",
      options,
    ];
    const ops = [
      put("code", "code", 0, 0, 6, 1, "cargo test --locked"),
      put("term", "terminal", 0, 2, 6, 3, "$ showtime doctor\n--json", {
        copy: "showtime doctor --json",
      }),
      put("box", "box", 7, 0, 4, 2, "Release tag", { copy: "v0.5.0" }),
      put("blank", "panel", 7, 3, 2, 2, "", { copy: "hidden value" }),
      put("plain", "box", 10, 3, 2, 2, "No button"),
      ["pause", "Ready?", "Commands"],
    ];
    run(
      ["emit", id],
      JSON.stringify({ v, rid, epoch, beat, lease, part: 0, ops }) + "\n",
    );
    await page.waitForSelector('#msg[data-state="ready"]');

    const button = (node) => page.locator(`.copy[data-copy=${node}]`);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    assert.equal(await page.locator(".copy").count(), 4);
    assert.equal(await page.locator("button button").count(), 0);

    // The selected question target and the camera survive every copy.
    await page.click("[data-id=plain]");
    const target = await page.innerText("#target");
    const camera = () => page.$eval("#world", (e) => e.style.transform);
    const before = await camera();
    for (const [node, value] of [
      ["code", "cargo test --locked"],
      ["term", "showtime doctor --json"],
      ["box", "v0.5.0"],
      ["blank", "hidden value"],
    ]) {
      await button(node).click();
      assert.equal(await clipboard(), value);
      assert.equal(await button(node).innerText(), "Copied");
      assert.equal(await button(node).getAttribute("aria-label"), "Copy");
      assert.equal(await page.innerText("#target"), target);
    }
    await page.waitForFunction(
      () => ![...document.querySelectorAll(".copy")].some((b) => b.dataset.state),
    );

    // Dragging from the button never pans the canvas.
    const box = await button("box").boundingBox();
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 85, box.y + 65, { steps: 4 });
    await page.mouse.up();
    assert.equal(await camera(), before);
    assert.equal(await page.innerText("#target"), target);

    // Without the Clipboard API the hidden-field fallback still copies.
    await page.evaluate(() => {
      window.writeText = navigator.clipboard.writeText;
      navigator.clipboard.writeText = undefined;
    });
    await button("code").click();
    assert.equal(await clipboard(), "cargo test --locked");
    await page.evaluate(
      () => (navigator.clipboard.writeText = window.writeText),
    );

    await page.click("#language");
    assert.equal(await button("code").getAttribute("aria-label"), "Copiar");
    await button("code").click();
    assert.equal(await button("code").innerText(), "Copiado");
    await page.click("#language");

    // At least 28 screen pixels, clear of its label and readable in both themes.
    const check = async (theme) => {
      await page.waitForFunction(
        () => !document.querySelector(".copy[data-state=copied]"),
      );
      // Button backgrounds fade between themes.
      await page.waitForTimeout(300);
      const found = await page.$$eval(".copy", (buttons) =>
        buttons.map((b) => {
          const r = b.getBoundingClientRect(),
            label = document.querySelector(`[data-id=${b.dataset.copy}]`),
            l = label?.getBoundingClientRect(),
            s = getComputedStyle(b);
          const light = (color) => {
            const [x, y, z] = color
              .match(/\d+/g)
              .map((n) => n / 255)
              .map((n) =>
                n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4,
              );
            return 0.2126 * x + 0.7152 * y + 0.0722 * z;
          };
          const [low, high] = [light(s.color), light(s.backgroundColor)].sort(
            (a, c) => a - c,
          );
          return {
            node: b.dataset.copy,
            size: Math.min(r.width, r.height),
            contrast: (high + 0.05) / (low + 0.05),
            covered:
              !!l && l.right > r.left + 1 && l.left < r.right - 1 &&
              l.bottom > r.top + 1 && l.top < r.bottom - 1,
            cursor: s.cursor,
          };
        }),
      );
      for (const b of found) {
        const what = theme + " " + JSON.stringify(b);
        assert(b.size >= 27.9 && b.contrast >= 4.5, what);
        assert(!b.covered && b.cursor === "pointer", what);
      }
      if (process.env.SHOWTIME_SHOTS)
        await page.screenshot({
          path: process.env.SHOWTIME_SHOTS + "/copy-" + theme + ".png",
        });
    };
    await check("dark");
    await page.click("#theme");
    await check("light");

    // Zoomed out, the hit target keeps its size.
    for (let i = 0; i < 6; i++) await page.click("#less");
    await page.waitForTimeout(200);
    assert((await button("code").boundingBox()).width >= 27.9);
    assert.deepEqual(errors, []);
    console.log("copy button values, target, drag, locale and themes passed");
  } finally {
    await browser?.close();
    if (id) execFileSync("showtime", ["stop", id]);
    else child.kill();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
