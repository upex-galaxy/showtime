// Run with Playwright and Google Chrome, and the built binary on PATH.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const files = {
  "frame.png":
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpkQwAAAABJRU5ErkJggg==",
  "other.gif": "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==",
};

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "showtime-img-"));
  const child = spawn("showtime", ["start", "Frames"]);
  let browser, id;
  try {
    const info = JSON.parse((await once(child.stdout, "data"))[0]);
    id = info.id;
    const run = (args, input) =>
      JSON.parse(execFileSync("showtime", args, { input, stdio: "pipe" }));
    const [frame, other] = Object.entries(files).map(([name, data]) => {
      writeFileSync(join(dir, name), Buffer.from(data, "base64"));
      return run(["image", id, "--path", join(dir, name)]).asset;
    });

    browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [],
      fetched = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.url().includes("/v1/assets/")) fetched.push(r.url());
    });
    await page.route("**/v1/assets/" + other, (r) => r.abort());
    await page.goto(info.url);
    await page.waitForSelector("#question");
    const claim = run(["take", id]);
    let part = 0;
    const emit = (ops) => {
      const { v, rid, epoch, beat, lease } = claim;
      const patch = { v, rid, epoch, beat, lease, part: part++, ops };
      run(["emit", id], JSON.stringify(patch) + "\n");
    };
    const image = (node, x, asset, fit) => [
      "put",
      node,
      "image",
      x,
      1,
      6,
      4,
      "Wide shot",
      "ink",
      { asset, fit },
    ];
    const loaded = (node) =>
      page.waitForFunction(
        (n) =>
          document.querySelector(`[data-id=${n}] img`)?.naturalWidth === 1,
        node,
      );

    emit([image("shot", 1, frame)]);
    await loaded("shot");
    assert.equal(await page.getAttribute("[data-id=shot] img", "alt"), "Wide shot");
    assert.equal(await page.innerText("[data-id=shot]"), "Wide shot");
    assert.equal(
      await page.$eval("[data-id=shot] img", (e) => getComputedStyle(e).objectFit),
      "contain",
    );
    await page.$eval("[data-id=shot] img", (e) => (e.kept = true));

    // A new stroke, then the same image moved and cropped differently.
    emit([["put", "note", "box", 9, 1, 3, 2, "New stroke", "blue"]]);
    await page.waitForSelector("[data-id=note]");
    emit([image("shot", 2, frame, "cover"), ["say", "s", "shot", "below", "Look"]]);
    await page.waitForSelector("[data-id=shot][data-fit=cover]");
    assert(await page.$eval("[data-id=shot] img", (e) => e.kept && e.complete));
    assert.equal(fetched.length, 1);

    emit([["clone", "twin", "shot", 8, 4]]);
    await loaded("twin");
    emit([image("lost", -8, other), ["pause", "Ready?", "Frames"]]);
    await page.waitForSelector("[data-id=lost] .missing");
    assert.equal(await page.innerText("[data-id=lost] .missing"), "Image unavailable");
    assert(await page.$eval("[data-id=shot] img", (e) => e.kept));
    assert.deepEqual(errors, []);
    console.log("images reused across redraws, clone and fallback passed");
  } finally {
    await browser?.close();
    if (id) execFileSync("showtime", ["stop", id]);
    else child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
