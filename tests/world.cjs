const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");

const labels = [
  "Leer el objetivo",
  "Revisar el alcance",
  "Ordenar las historias",
  "Crear el plan",
  "Asignar responsables",
  "Preparar el entorno",
  "Abrir la rama",
  "Escribir las pruebas",
  "Implementar el cambio",
  "Ejecutar la suite",
  "Revisar el diff",
  "Enviar el informe",
  "Recibir el aviso",
  "Consultar el estado",
  "Verificar la evidencia",
  "Resolver pendientes",
  "Registrar el resultado",
  "Cerrar la historia",
];
const titles = [
  "PLAN · Sprint Conductor organiza el trabajo",
  "EJECUCIÓN · El equipo entrega evidencia",
  "CIERRE: el conductor comprueba, no se fía del aviso",
];
const nodes = titles.map((title, i) => [
  "put",
  "title" + i,
  "text",
  -10,
  i * 5.4 - 4,
  20,
  0.8,
  title,
  "ink",
]);
const links = [];
labels.forEach((label, i) => {
  const row = Math.floor(i / 3),
    col = row % 2 ? 2 - (i % 3) : i % 3;
  nodes.push([
    "put",
    "step" + i,
    "box",
    col * 7 - 10,
    Math.floor(i / 6) * 5.4 + (row % 2) * 2 - 2.8,
    6,
    1.2,
    label,
    ["blue", "amber", "green"][Math.floor(i / 6)],
  ]);
  if (i)
    links.push(["link", "arrow" + i, "step" + (i - 1), "step" + i, "solid"]);
});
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
      viewport: { width: 1720, height: 1170 },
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

    emit(0, nodes);
    emit(1, [
      ...links,
      ["pause", "Qué evidencia falta para cerrar la historia?", "Evidencia"],
    ]);
    await state("ready");
    const camera = () => page.evaluate(() => ({ ...paper.camera }));
    const before = await camera();
    const check = async () => {
      assert.deepEqual(
        await page.locator("[data-shape=box]").allTextContents(),
        labels,
      );
      assert.equal(await page.locator("[data-link]").count(), 17);
      assert.deepEqual(
        await page.evaluate(() => {
          const errors = [];
          const bounds = paper.getBoundingClientRect();
          const boxes = [...document.querySelectorAll(".label")];
          for (const el of boxes) {
            const r = el.getBoundingClientRect();
            if (
              el.scrollHeight > el.clientHeight + 1 ||
              el.scrollWidth > el.clientWidth + 1 ||
              r.left < bounds.left ||
              r.right > bounds.right ||
              r.top < bounds.top ||
              r.bottom > bounds.bottom
            )
              errors.push(el.dataset.id);
          }
          for (const path of document.querySelectorAll("[data-link]")) {
            const m = path.getScreenCTM(),
              length = path.getTotalLength();
            for (const el of boxes.filter((e) => e.dataset.shape === "text")) {
              const r = el.getBoundingClientRect();
              for (let i = 0; i <= length; i += 2) {
                const p = path.getPointAtLength(i).matrixTransform(m);
                if (
                  p.x > r.left &&
                  p.x < r.right &&
                  p.y > r.top &&
                  p.y < r.bottom
                ) {
                  errors.push(path.dataset.link);
                  break;
                }
              }
            }
          }
          return errors;
        }),
        [],
      );
    };
    await check();
    await shot("v030-dark-overview");
    await page.click("#theme");
    await shot("v030-light-overview");
    await page.click("#language");
    assert.equal(await page.innerText("#fit"), "Encuadrar");
    const point = await page.locator("[data-id=step13]").boundingBox();
    const x = point.x + point.width / 2,
      y = point.y + point.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -525);
    await page.waitForTimeout(250);
    const after = await camera();
    assert(after.scale > before.scale * 2);
    const anchored = await page.locator("[data-id=step13]").boundingBox();
    assert(
      Math.abs(anchored.x + anchored.width / 2 - x) < 2 &&
        Math.abs(anchored.y + anchored.height / 2 - y) < 2,
    );
    await page.mouse.down();
    await page.mouse.move(x + 70, y - 170, { steps: 12 });
    await page.mouse.up();
    const moved = await camera();
    assert(
      Math.abs(moved.x - after.x - 70) < 2 &&
        Math.abs(moved.y - after.y + 170) < 2,
    );
    assert.equal(await page.innerText("#target"), "");
    await page.evaluate(() => render(seen));
    assert.deepEqual(await camera(), moved);
    await shot("v030-light-detail");
    await page.click("#theme");
    await shot("v030-dark-detail");
    await page.evaluate(() =>
      window.addEventListener(
        "contextmenu",
        (e) => (window.prevented = e.defaultPrevented),
      ),
    );
    await page.mouse.click(x, y, { button: "right" });
    assert.equal(await page.evaluate(() => window.prevented), false);
    assert.deepEqual(await camera(), moved);
    await page.click("#fit");
    await check();
    assert.deepEqual(await camera(), before);
    console.log(
      "18 labels, 17 routes, pan, anchored wheel, redraw, right click and Fit passed",
    );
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
