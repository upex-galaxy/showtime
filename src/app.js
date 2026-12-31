"use strict";
const $ = (id) => document.getElementById(id),
  paper = $("paper"),
  world = $("world"),
  msg = $("msg"),
  q = $("question"),
  reduce = matchMedia("(prefers-reduced-motion: reduce)");
const make = (tag, text) => {
  let el = document.createElement(tag);
  el.textContent = text;
  return el;
};
const patches = new Map(),
  actions = new Map(),
  scenes = new Map([[0, new Map()]]),
  choices = new Map();
const root = document.documentElement;
const t = (es, en) => (root.lang === "es" ? es : en);
let activity = "ready";
function indicate(state) {
  activity = state;
  msg.dataset.state = state;
  msg.textContent = {
    ready: t("Te escucho", "Listening"),
    thinking: t("Pensando…", "Thinking…"),
    drawing: t("Dibujando…", "Drawing…"),
    saved: t("Escena guardada", "Saved scene"),
    main: t("En el hilo principal", "Back to lesson"),
    offline: t("Sin conexión", "Offline"),
    closed: t("Sesión cerrada", "Lesson closed"),
    error: t("Dibujo detenido", "Drawing stopped"),
    retry: t("No se pudo enviar", "Couldn’t send"),
    reload: t("Recargá para seguir en esta pestaña", "Reload to continue here"),
  }[state];
}
function translate() {
  for (const [id, copy] of Object.entries({
    welcome: t("La sala está lista", "You're all set"),
    preparing: t(
      "Preparando la primera escena…",
      "Preparing the opening scene…",
    ),
    retry: t("Reintentar", "Try again"),
    pause: paused ? t("Reanudar", "Resume") : t("Pausa", "Pause"),
    resetDock: t("Restablecer barra", "Reset bar"),
    more: t("Más", "More"),
    fit: t("Encuadrar", "Fit"),
    closeLesson: t("Salir", "Leave"),
    transcript: t("Texto", "Transcript"),
    home: t("Volver al hilo", "Back to lesson"),
    next: t("Siguiente →", "Next →"),
  }))
    $(id).textContent = copy;
  $("send").title = $("send").ariaLabel = t("Enviar", "Send");

  $("less").ariaLabel = t("Alejar", "Zoom out");
  $("plus").ariaLabel = t("Acercar", "Zoom in");
  q.ariaLabel = t("Tu pregunta", "Your question");
  $("back").ariaLabel = t("Atrás", "Back");
  $("forward").ariaLabel = t("Adelante", "Forward");
  $("branches").ariaLabel = t("Historial", "History");
  hint();
  theme(sessionStorage.theme === "light");
  for (const button of world.querySelectorAll(".copy")) copyState(button);
  indicate(activity);
  $("language").ariaLabel = t("Cambiar a inglés", "Switch to Spanish");
  $("language").ariaPressed = String(root.lang === "es");
  controls();
}
function hint() {
  q.placeholder =
    q.clientWidth < 360
      ? t("Preguntá cuando quieras…", "Ask anytime…")
      : t(
          "Preguntá o interrumpí en cualquier momento…",
          "Ask or interrupt at any time…",
        );
}
new ResizeObserver(hint).observe(q);
function theme(light) {
  root.classList.toggle("light", light);
  $("theme").textContent = light ? "☾" : "☼";
  $("theme").title = $("theme").ariaLabel = light
    ? t("Modo oscuro", "Dark mode")
    : t("Modo claro", "Light mode");
}

$("theme").onclick = () => {
  const light = !root.classList.contains("light");
  theme(light);
  sessionStorage.theme = light ? "light" : "dark";
};
const tools = document.querySelector(".tools");
document.addEventListener("click", (e) => {
  if (!tools.contains(e.target)) tools.open = false;
});
let writer = root.dataset.writer,
  offset = 0,
  epoch = 0,
  seen = 0,
  queue = [],
  active = null,
  paused = false,
  pending = null,
  busy = false,
  bookmark = null,
  target = null,
  manual = false,
  retry = null;
function svg(tag, attrs, parent) {
  let el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (let [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.append(el);
  return el;
}
// Bend each pass independently, keeping the pen marks stable on replay.
function roundedBox(l, t, r, b, pass) {
  const radius = Math.min(18, (r - l) / 6, (b - t) / 6);
  const d = pass ? -3 : 4,
    x = (l + r) / 2,
    y = (t + b) / 2;
  return [
    "M",
    l + radius,
    t,
    "Q",
    x,
    t - d,
    r - radius,
    t + 1,
    "Q",
    r,
    t,
    r,
    t + radius,
    "Q",
    r + d,
    y,
    r - 1,
    b - radius,
    "Q",
    r,
    b,
    r - radius,
    b,
    "Q",
    x,
    b + d,
    l + radius,
    b,
    "Q",
    l,
    b,
    l,
    b - radius,
    "Q",
    l - d,
    y,
    l,
    t + radius,
    "Q",
    l,
    t,
    l + radius,
    t,
    "Z",
  ].join(" ");
}
// Try both axes and route outside the endpoints when a heading blocks the gap.
function route(a, b, boxes) {
  let best,
    score = Infinity;
  for (const flip of [false, true]) {
    const project = ({ x, y, w, h }) =>
      flip ? { x: y, y: x, w: h, h: w } : { x, y, w, h };
    const A = project(a),
      B = project(b);
    const obstacles = boxes.filter((o) => o !== a && o !== b).map(project);
    const near = Math.min(A.x - A.w / 2, B.x - B.w / 2),
      far = Math.max(A.x + A.w / 2, B.x + B.w / 2);
    const lanes = new Set([(A.x + B.x) / 2, near - 22, far + 22]);
    // Include edges of intervening obstacles, even for very wide text.
    for (const o of obstacles) {
      if (
        o.y + o.h / 2 < Math.min(A.y, B.y) ||
        o.y - o.h / 2 > Math.max(A.y, B.y)
      )
        continue;
      lanes.add(o.x - o.w / 2 - 20);
      lanes.add(o.x + o.w / 2 + 20);
    }
    for (const lane of lanes) {
      const edge = (o) => o.x + (Math.sign(lane - o.x) * o.w) / 2;
      if (Math.abs(lane - A.x) < A.w / 2 || Math.abs(lane - B.x) < B.w / 2)
        continue;
      if (
        A.y === B.y &&
        (lane < Math.min(A.x, B.x) || lane > Math.max(A.x, B.x))
      )
        continue;
      const path = [
        [edge(A), A.y],
        [lane, A.y],
        [lane, B.y],
        [edge(B), B.y],
      ];
      let cost =
        Math.abs(edge(A) - lane) +
        Math.abs(edge(B) - lane) +
        Math.abs(A.y - B.y);
      if (cost >= score) continue;
      for (const o of obstacles) {
        if (
          path.slice(1).some(([x, y], i) => {
            const [u, v] = path[i];
            return (
              Math.min(x, u) < o.x + o.w / 2 + 9 &&
              Math.max(x, u) > o.x - o.w / 2 - 9 &&
              Math.min(y, v) < o.y + o.h / 2 + 9 &&
              Math.max(y, v) > o.y - o.h / 2 - 9
            );
          })
        )
          cost += 1e6;
        if (cost >= score) break;
      }
      if (cost < score) {
        score = cost;
        best = flip ? path.map(([x, y]) => [y, x]) : path;
      }
    }
  }
  return (
    best ?? [
      [a.x, a.y],
      [b.x, b.y],
    ]
  );
}
// Screen pixels; paintCamera counter-scales the button when zoomed out.
const copySize = 28;
function copyState(button, state = button.dataset.state) {
  button.dataset.state = state || "";
  button.textContent =
    state === "copied"
      ? t("Copiado", "Copied")
      : state === "failed"
        ? t("No se copió", "Not copied")
        : "⧉";
  button.title = button.ariaLabel = t("Copiar", "Copy");
}
async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    // No Clipboard API, or permission denied: copy through a hidden field.
    const field = make("textarea", value),
      focused = document.activeElement;
    field.style.cssText = "position:fixed;opacity:0";
    document.body.append(field);
    field.select();
    const done = document.execCommand("copy");
    field.remove();
    focused?.focus();
    return done;
  }
}
// A sibling of the node label, which is itself a button.
function copyButton(id, value, b) {
  const el = make("button");
  el.type = "button";
  el.className = "copy";
  el.dataset.copy = id;
  el.style.left = b.x + b.w / 2 - 2 + "px";
  el.style.top = b.y - b.h / 2 + 2 + "px";
  copyState(el);
  let timer;
  el.onclick = async (e) => {
    e.stopPropagation();
    const done = await copyText(value);
    copyState(el, done ? "copied" : "failed");
    el.setAttribute("aria-live", "polite");
    clearTimeout(timer);
    timer = setTimeout(() => copyState(el, ""), 1500);
  };
  world.append(el);
}
// Keep a label clear of the corner that holds the copy button.
function beside(area, b, left, room) {
  const edge = b.x + b.w / 2 - room,
    over = area.x + area.w / 2 - edge;
  if (over <= 0 || area.y - area.h / 2 >= b.y - b.h / 2 + room) return area;
  // Left aligned code only gives up its right side; centered text stays centered.
  const w = Math.max(area.w / 2, area.w - (left ? over : over * 2));
  return { ...area, x: left ? area.x - (area.w - w) / 2 : area.x, w };
}
// One element per node and image, moved between redraws so that nothing reloads.
const pictures = new Map();
function render(cursor, ops = []) {
  const prev = paper.camera;
  const scene = scenes.get(cursor),
    nodes = [...scene.values()].filter((o) => o[0] === "put");
  world.replaceChildren();
  $("rail").replaceChildren();
  $("outline").replaceChildren();
  let layer = svg("svg", { "aria-hidden": true }, world),
    W = paper.clientWidth,
    H = paper.clientHeight;
  const focus = ops.find((o) => o[0] === "focus"),
    scope = focus ? nodes.filter((o) => focus[1].includes(o[1])) : nodes;
  $("waiting").hidden = !!nodes.length || !!cursor;
  if (!nodes.length) {
    manual = false;
    paper.camera = null;
    $("percent").textContent = "100%";
    return;
  }
  let x0 = Math.min(...scope.map((o) => o[3])),
    y0 = Math.min(...scope.map((o) => o[4])),
    x1 = Math.max(...scope.map((o) => o[3] + o[5])),
    y1 = Math.max(...scope.map((o) => o[4] + o[6]));
  // Layout once in world pixels. Camera changes never reflow labels.
  const scale = 100;
  if (!manual) {
    const fit = Math.max(
      0.01,
      Math.min((W - 64) / (x1 - x0), (H - 96) / (y1 - y0), 118),
    );
    paper.minZoom = Math.min(15, fit);
    paper.camera = {
      x: W / 2 - ((x0 + x1) * fit) / 2,
      y: (H - 40) / 2 - ((y0 + y1) * fit) / 2,
      scale: fit,
    };
    paintCamera(prev && ops.length ? (focus ? focus[2] : 230) : 0);
  }
  const boxes = new Map(),
    occupied = [],
    changed = new Set(ops.map((o) => o[1]));
  for (let [, id, , x, y, w, h] of nodes) {
    let b = {
      x: (x + w / 2) * scale,
      y: (y + h / 2) * scale,
      w: w * scale,
      h: h * scale,
    };
    boxes.set(id, b);
    occupied.push(b);
  }
  function stroke(id, d, color, fill = "none", dash = false) {
    let path = svg(
      "path",
      {
        d,
        stroke: color,
        fill,
        "stroke-width": 2.3,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      },
      layer,
    );
    if (dash) path.setAttribute("stroke-dasharray", "7 6");
    if (changed.has(id) && !reduce.matches && !dash) {
      path.setAttribute("pathLength", "1");
      let len = 1;
      path.animate(
        [
          {
            strokeDasharray: String(len),
            strokeDashoffset: len,
            fillOpacity: 0,
          },
          { strokeDasharray: String(len), strokeDashoffset: 0, fillOpacity: 1 },
        ],
        { duration: 300, easing: "ease-out" },
      );
    }
  }
  function picture(id, text, b, opt) {
    const key = id + " " + opt.asset,
      known = pictures.get(key),
      name = text || t("Imagen", "Image");
    const el = label(id, name, b, false, !known);
    el.dataset.shape = "image";
    el.dataset.fit = opt.fit === "cover" ? "cover" : "contain";
    el.style.fontSize = Math.max(9, Math.min(18, b.h * 0.1)) + "px";
    let view = known;
    if (!view) {
      view = make("img");
      view.decoding = "sync";
      view.draggable = false;
      view.onerror = () => {
        const notice = make("span");
        notice.className = "missing";
        notice.textContent = t("Imagen no disponible", "Image unavailable");
        notice.setAttribute("role", "img");
        notice.setAttribute("aria-label", view.alt);
        view.replaceWith(notice);
        pictures.set(key, notice);
      };
      view.src = "/v1/assets/" + encodeURIComponent(opt.asset);
      pictures.set(key, view);
    }
    if (view.tagName === "IMG") view.alt = name;
    el.replaceChildren(view);
    if (text) el.append(make("span", text));
  }
  function label(id, text, b, note = false, fade = true) {
    let el = make("button", text);
    el.className = note ? "label note" : "label";
    el.dataset.id = id;
    el.onclick = () => {
      target = id;
      $("target").textContent = text + " ×";
    };
    Object.assign(el.style, {
      width: b.w + "px",
      left: b.x - b.w / 2 + "px",
      top: b.y - b.h / 2 + "px",
      fontSize: Math.max(15, Math.min(23, scale * 0.29)) + "px",
    });
    if (!note) el.style.height = b.h + "px";
    else el.setAttribute("role", "status");
    world.append(el);
    if (fade && changed.has(id) && !reduce.matches)
      el.animate([{ opacity: 0 }, { opacity: 1 }], 250);
    return el;
  }
  for (let [type, id, from, to, style] of scene.values()) {
    $("outline").append(
      make(
        "p",
        type === "put"
          ? scene.get(id)[7]
          : type === "say"
            ? style
            : scene.get(from)[7] + " → " + scene.get(to)[7],
      ),
    );
    if (type !== "link") continue;
    let a = boxes.get(from),
      b = boxes.get(to);
    const points = route(a, b, occupied);
    const [u, v] = points.at(-1),
      [x, y] = points.at(-2);
    const angle = Math.atan2(v - y, u - x),
      length = Math.min(15, Math.hypot(v - y, u - x) * 0.7);
    const wing = (r) => [
      u - length * Math.cos(angle + r),
      v - length * Math.sin(angle + r),
    ];
    stroke(
      id,
      "M" + points.join(" L"),
      "var(--ink)",
      "none",
      style === "dashed",
    );
    layer.lastChild.dataset.link = id;
    stroke(
      id,
      "M" + wing(0.5) + " L" + [u, v] + " " + wing(-0.5),
      "var(--ink)",
    );
  }
  // One SVG per depth keeps foreground paths above lower HTML labels.
  let depth = 0;
  const measured = [];
  nodes.sort((a, b) => (a[9]?.z ?? 0) - (b[9]?.z ?? 0));
  for (let [, id, shape, , , , , text, tone, opt = {}] of nodes) {
    if ((opt.z ?? 0) !== depth) {
      depth = opt.z;
      layer = svg("svg", { "aria-hidden": true }, world);
    }
    const b = boxes.get(id),
      { x, y, w, h } = b,
      l = x - w / 2,
      r = x + w / 2,
      t = y - h / 2,
      f = y + h / 2;
    const ink = "var(--" + tone + ")",
      fill = "var(--" + tone + "Fill)";
    const draw = (d, bg = "none", color = ink) => stroke(id, d, color, bg);
    const oval = (cx, cy, rx, ry, bg) =>
      draw(
        `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`,
        bg,
      );
    const frame = (shift = 0) =>
      draw(
        roundedBox(l + shift, t - shift, r + shift, f - shift, 0),
        fill,
        "var(--soft)",
      );
    let area = b;
    const bar = Math.min(44, h * 0.22);
    switch (shape) {
      case "window":
      case "terminal":
        frame();
        draw(`M${l} ${t + bar}H${r}`, "none", "var(--soft)");
        for (const [i, color] of ["red", "amber", "green"].entries())
          svg(
            "circle",
            {
              cx: l + bar * (0.55 + i * 0.4),
              cy: t + bar / 2,
              r: bar * 0.1,
              fill: "var(--" + color + ")",
            },
            layer,
          );
        area =
          shape === "window"
            ? { x, y: t + bar / 2, w: w * 0.68, h: bar }
            : { x, y: y + bar / 2, w: w * 0.94, h: h - bar };
        break;
      case "tabs":
        draw(`M${l} ${f}H${r}`, "none", "var(--line)");
        draw(
          `M${l} ${f}h${w / text.split("|").length}`,
          "none",
          "var(--accent)",
        );
        break;
      case "stack":
        frame(8);
        frame(4);
        frame();
        break;
      case "panel":
      case "card":
      case "code":
        frame();
        break;
      case "book":
        frame();
        draw(
          `M${l + w * 0.13} ${t}V${f} M${r - w * 0.24} ${t}v${h * 0.23}l${w * 0.06} ${-h * 0.05}l${w * 0.06} ${h * 0.05}V${t}`,
          ink,
        );
        break;
      case "doc": {
        const d = Math.min(w, h) * 0.2;
        draw(
          `M${l} ${t}H${r - d}L${r} ${t + d}V${f}H${l}Z M${r - d} ${t}v${d}h${d}`,
          fill,
        );
        draw(
          `M${l + w * 0.2} ${t + h * 0.7}h${w * 0.6} M${l + w * 0.2} ${t + h * 0.8}h${w * 0.38}`,
        );
        break;
      }
      case "database": {
        const d = Math.min(w * 0.16, h * 0.15);
        draw(
          `M${l} ${t + d}V${f - d}a${w / 2} ${d} 0 0 0 ${w} 0V${t + d}Z`,
          fill,
        );
        oval(x, t + d, w / 2, d, fill);
        draw(`M${l} ${f - 2 * d}a${w / 2} ${d} 0 0 0 ${w} 0`);
        break;
      }
      case "person": {
        const u = Math.min(w / 6, h / (text ? 10 : 8)),
          cy = t + u * 1.2;
        oval(x, cy, u, u, fill);
        draw(
          `M${x} ${cy + u}v${u * 3}l${-u * 1.7} ${2.3 * u}M${x} ${cy + 4 * u}l${u * 1.7} ${2.3 * u}`,
        );
        const arm = (sign) =>
          draw(
            `M${x} ${cy + 2 * u}l${sign * 1.6 * u} ${0.5 * u}l${sign * u} ${(opt.pose === "cheer" || (sign === 1 && opt.pose === "wave") ? -2 : 1) * u}`,
          );
        arm(1);
        arm(-1);
        draw(
          `M${x - u * 0.4} ${cy + 0.2 * u}q${u * 0.4} ${u * 0.55} ${0.8 * u} 0`,
        );
        area = { x, y: f - u, w, h: u * 2 };
        break;
      }
      case "circle":
        oval(x, y, Math.min(w, h) / 2, Math.min(w, h) / 2, fill);
        break;
      case "line":
      case "path":
      case "poly":
      case "arc": {
        const pts = opt.points.map(([a, c]) =>
          [l + a * w, t + c * h].join(" "),
        );
        draw(
          "M" +
            pts[0] +
            (shape === "arc" ? "Q" : "L") +
            pts.slice(1).join(" ") +
            (shape === "poly" ? "Z" : ""),
          shape === "poly" ? fill : "none",
        );
        break;
      }
      case "image":
      case "text":
      case "emoji":
      case "badge":
      case "pill":
        break;
      default:
        for (let j of [0, 1]) {
          let d =
            shape === "ellipse"
              ? `M${l} ${y}a${w / 2} ${h / 2} 0 1 0 ${w} 0a${w / 2} ${h / 2} 0 1 0 ${-w} 0`
              : shape === "diamond"
                ? "M" + [x, t] + "L" + [r, y, x, f, l, y] + "Z"
                : roundedBox(l, t, r, f, j);
          draw(d, j ? "none" : fill);
          if (j) {
            layer.lastChild.setAttribute("transform", "translate(1.6 -1.4)");
            layer.lastChild.setAttribute("opacity", ".38");
          }
        }
    }
    if (shape === "image") {
      picture(id, text, b, opt);
      world.lastChild.style.color = ink;
      continue;
    }
    const code = shape === "code" || shape === "terminal",
      value = opt.copy ?? (code ? text : "");
    if (value)
      area = beside(
        area,
        b,
        code,
        copySize * Math.max(1, scale / paper.camera.scale) + 4,
      );
    if (!text && !["badge", "pill"].includes(shape)) {
      if (value) copyButton(id, value, b);
      continue;
    }
    const el = label(id, text, area);
    el.dataset.shape = shape;
    el.style.color = ink;
    if (shape === "tabs")
      el.replaceChildren(...text.split("|").map((v) => make("span", v.trim())));
    if (["badge", "pill"].includes(shape)) el.style.background = fill;
    if (shape === "emoji") el.style.fontSize = Math.min(w, h) * 0.8 + "px";
    else if (
      opt.z !== undefined ||
      !["ellipse", "diamond", "text", "box"].includes(shape)
    )
      el.style.fontSize =
        Math.max(
          9,
          Math.min(
            22,
            area.h * 0.52,
            scale * (shape === "code" || shape === "terminal" ? 0.17 : 0.21),
          ),
        ) + "px";
    measured.push({ el, area });
    if (value) copyButton(id, value, b);
  }
  // Shrink only where the authored rectangle needs it. Keep the full text.
  let pendingLabels = measured;
  for (let pass = 0; pass < 5 && pendingLabels.length; pass++) {
    pendingLabels = pendingLabels.filter(
      ({ el, area }) =>
        el.scrollWidth > area.w + 1 || el.scrollHeight > area.h + 1,
    );
    for (const { el } of pendingLabels)
      el.style.fontSize = parseFloat(el.style.fontSize) * 0.82 + "px";
  }
  const cam = paper.camera,
    ratio = cam.scale / scale;
  for (let [type, id, anchor, side, text] of scene.values()) {
    if (type !== "say") continue;
    let a = boxes.get(anchor),
      w = Math.min(325, (W - 24) / ratio),
      el = label(id, text, { w, x: 0, y: 0, h: 0 }, true),
      h = el.offsetHeight;
    let placed = false;
    for (let s of [side, "below", "above", "left", "right"]) {
      let x =
          a.x +
          (s === "left" ? -1 : s === "right" ? 1 : 0) * ((a.w + w) / 2 + 12),
        y =
          a.y +
          (s === "above" ? -1 : s === "below" ? 1 : 0) * ((a.h + h) / 2 + 12);
      if (
        cam.x + (x - w / 2) * ratio < 0 ||
        cam.x + (x + w / 2) * ratio > W ||
        cam.y + (y - h / 2) * ratio < 0 ||
        cam.y + (y + h / 2) * ratio > H - 42 ||
        occupied.some(
          (b) =>
            Math.abs(b.x - x) < (b.w + w) / 2 &&
            Math.abs(b.y - y) < (b.h + h) / 2,
        )
      )
        continue;
      occupied.push({ x, y, w, h });
      el.style.left = x - w / 2 + "px";
      el.style.top = y - h / 2 + "px";
      placed = true;
      break;
    }
    if (!placed) {
      el.remove();
      $("rail").append(make("p", scene.get(anchor)[7] + " · " + text));
    }
  }
}
function freeze() {
  paused = true;
  paper.getAnimations({ subtree: true }).forEach((a) => a.pause());
  $("pause").textContent = t("Reanudar", "Resume");
}
function thaw() {
  paused = false;
  $("pause").textContent = t("Pausa", "Pause");
  paper.getAnimations({ subtree: true }).forEach((a) => a.play());
  pump();
}
function controls() {
  $("send").disabled = !!pending || !q.value.trim();
  let p = patches.get(seen),
    last = p?.ops.at(-1);
  $("prompt").textContent =
    last?.[0] === "pause"
      ? last[1]
      : last?.[0] === "end"
        ? t("Para seguir explorando", "Keep exploring")
        : "";
  $("topics").replaceChildren();
  if (last?.[0] === "end")
    for (let topic of last[1]) {
      let b = make("button", topic);
      b.onclick = () => submit("ask", topic);
      $("topics").append(b);
    }
  $("next").disabled =
    !seen ||
    busy ||
    !!pending ||
    !!active ||
    !!queue.length ||
    last?.[0] === "end";
  $("back").disabled =
    !seen || busy || !actions.get(Number(p.beat.slice(1))).seen;
  $("forward").disabled = !choices.has(seen) || busy;
  $("home").disabled = busy;
  $("home").hidden = bookmark === null;
  $("branches").disabled = busy;
  $("branches").value = seen;
}
function pump() {
  if (active || paused || pending || !queue.length) return;
  let e = queue.shift();
  if (e.epoch !== epoch) return pump();
  let marker = (active = e);
  indicate("drawing");
  render(e.seq, queue.length ? [] : e.payload.ops);
  controls();
  Promise.allSettled(
    paper.getAnimations({ subtree: true }).map((a) => a.finished),
  ).then(() => {
    if (active !== marker || epoch !== e.epoch) return;
    seen = e.seq;
    bookmark = origin(seen);
    active = null;
    if (e.payload.done) {
      busy = false;
      indicate("ready");
    }
    controls();
    pump();
  });
}
function receive(e) {
  offset = e.seq;
  if (e.kind === "accepted") {
    if (e.epoch > epoch) {
      active = null;
      queue = [];
      paused = false;
      seen = e.payload.seen;
      render(seen);
    }
    actions.set(e.epoch, e.payload);
    if (e.epoch >= epoch) {
      epoch = e.epoch;
      busy = true;
      if (!seen && e.payload.seen && !active) {
        seen = e.payload.seen;
        render(seen);
      }
      indicate("thinking");
    }
  }
  if (e.kind === "claimed" && e.epoch === epoch) indicate("thinking");
  if (e.kind === "error" && e.epoch === epoch) {
    busy = false;
    indicate("error");
    controls();
  }
  if (e.kind !== "patch") {
    controls();
    return;
  }
  let p = e.payload,
    s = new Map(scenes.get(p.parent));
  for (let op of p.ops) {
    let [t, id] = op;
    if (t === "drop") {
      s.delete(id);
      for (let [k, v] of s)
        if (
          (v[0] === "link" && (v[2] === id || v[3] === id)) ||
          (v[0] === "say" && v[2] === id)
        )
          s.delete(k);
    } else if (["put", "say", "link"].includes(t)) s.set(id, op);
  }
  scenes.set(e.seq, s);
  patches.set(e.seq, p);
  if (p.done) {
    let a = actions.get(e.epoch);
    if (a.kind !== "ask") choices.set(a.seen, e.seq);
    $("branches").add(new Option(a.text || p.ops.at(-1)[1], e.seq));
  }
  if (e.epoch === epoch) {
    queue.push(e);
    if (active && !paused)
      paper.getAnimations({ subtree: true }).forEach((a) => a.finish());
    pump();
  }
}
async function stream() {
  while (writer) {
    try {
      let r = await fetch("/v1/events?after=" + offset);
      if (!r.ok) throw Error();
      let data = await r.text();
      if (activity === "offline") indicate(busy ? "thinking" : "ready");
      if (!offset)
        epoch = Math.max(epoch, Number(data.match(/: epoch (\d+)/)?.[1] || 0));
      let events = data
        .split("\n")
        .filter((s) => s.startsWith("data: "))
        .map((s) => JSON.parse(s.slice(6)));
      if (!offset && events.length) {
        epoch = Math.max(epoch, ...events.map((e) => e.epoch));
        let a = events.find((e) => e.epoch === epoch && e.kind === "accepted");
        if (a?.payload.kind === "ask") bookmark = a.payload.seen;
      }
      for (let e of events) if (e.seq > offset) receive(e);
    } catch {
      indicate("offline");
    }
    await new Promise((r) => setTimeout(r, 65));
  }
}
async function post(path, a) {
  let r = await fetch(path, {
    method: "POST",
    headers: { "X-Writer": writer },
    body: JSON.stringify(a),
  });
  if (!r.ok) throw Error(r.status);
  return r.json();
}
async function submit(kind, text) {
  if (pending) return;
  freeze();
  active = null;
  queue = [];
  busy = true;
  let a = (pending = retry || {
    v: 1,
    rid: "r" + crypto.randomUUID().replaceAll("-", "").slice(0, 24),
    kind,
    base: patches.get(seen)?.beat || "b0",
    seen,
    ...(kind === "ask" ? { target, text } : {}),
  });
  if (!retry) epoch++;
  indicate("thinking");
  controls();
  try {
    let r = await post("/v1/actions", a);
    epoch = r.epoch;
    retry = null;
    $("retry").hidden = true;
    if (a.kind === "ask" && bookmark === null) bookmark = seen;
    q.value = "";
    $("send").disabled = true;
    $("target").click();
    indicate(kind === "end" ? "closed" : "thinking");
    pending = null;
    if (kind === "end") {
      writer = "";
      $("ask").hidden = true;
      return;
    }
    thaw();
  } catch (e) {
    pending = null;
    retry = a;
    $("retry").hidden = false;
    indicate(e.message === "403" ? "reload" : "retry");
  }
}
function origin(n) {
  let root = null;
  while (n) {
    let p = patches.get(n),
      a = actions.get(Number(p.beat.slice(1)));
    if (a.kind === "ask") root = a.seen;
    n = a.seen;
  }
  return root;
}
function go(n) {
  if (busy || !scenes.has(n)) return;
  seen = n;
  bookmark = origin(n);
  render(n);
  controls();
  indicate("saved");
}
$("back").onclick = () => {
  let p = patches.get(seen);
  if (p) {
    let base = actions.get(Number(p.beat.slice(1))).seen;
    choices.set(base, seen);
    go(base);
  }
};
$("forward").onclick = () => go(choices.get(seen));
$("branches").onchange = (e) => go(+e.target.value);
$("next").onclick = () =>
  choices.has(seen) ? go(choices.get(seen)) : submit("next");
$("home").onclick = () => {
  if (busy) return;
  let n = bookmark;
  let saved = choices.get(n);
  if (
    saved &&
    actions.get(Number(patches.get(saved).beat.slice(1))).kind === "ask"
  )
    choices.delete(n);
  bookmark = null;
  let old = [...patches].find(
    ([i, p]) => p.done && p.beat === patches.get(n)?.beat,
  );
  go(old?.[0] ?? n);
  if (bookmark === null) indicate("main");
  if (!patches.get(seen)?.done) {
    if (choices.has(seen)) go(choices.get(seen));
    else submit("resume");
  }
};
$("target").onclick = () => {
  target = null;
  $("target").textContent = "";
};
$("pause").onclick = () => (paused ? thaw() : freeze());
function paintCamera(duration = 0) {
  const { x, y, scale } = paper.camera;
  const before = world.getAnimations().length
    ? getComputedStyle(world).transform
    : world.style.transform;
  world.getAnimations().forEach((a) => a.cancel());
  world.style.transform = `translate(${x}px,${y}px) scale(${scale / 100})`;
  world.style.setProperty("--unzoom", Math.max(1, 100 / scale));
  $("percent").textContent =
    (scale < 1 ? scale.toFixed(2) : Math.round(scale)) + "%";
  if (duration && before && !reduce.matches)
    world.animate(
      [{ transform: before }, { transform: world.style.transform }],
      { duration, easing: "ease-out" },
    );
}
$("fit").onclick = () => {
  manual = false;
  render(active?.seq ?? seen);
};
function zoomAt(factor, x = paper.clientWidth / 2, y = paper.clientHeight / 2) {
  const c = paper.camera;
  if (!c) return;
  manual = true;
  const scale = Math.max(paper.minZoom, Math.min(400, c.scale * factor));
  const r = scale / c.scale;
  paper.camera = { x: x + (c.x - x) * r, y: y + (c.y - y) * r, scale };
  paintCamera(85);
}
$("less").onclick = () => zoomAt(1 / 1.2);
$("plus").onclick = () => zoomAt(1.2);
paper.onwheel = (e) => {
  if (!paper.camera || e.target.closest("#zoomBar")) return;
  e.preventDefault();
  const rect = paper.getBoundingClientRect();
  const delta =
    e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1);
  zoomAt(
    Math.exp(-delta * (e.ctrlKey ? 0.008 : 0.0015)),
    e.clientX - rect.left,
    e.clientY - rect.top,
  );
};
let drag = null;
paper.onpointerdown = (e) => {
  if (
    e.button !== 0 ||
    !e.isPrimary ||
    !paper.camera ||
    e.target.closest("#zoomBar, .copy")
  )
    return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
};
paper.onpointermove = (e) => {
  if (drag?.id !== e.pointerId || !(e.buttons & 1) || !paper.camera) return;
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  paper.setPointerCapture(e.pointerId);
  paper.classList.add("dragging");
  manual = drag.moved = true;
  drag.x = e.clientX;
  drag.y = e.clientY;
  paper.camera.x += dx;
  paper.camera.y += dy;
  paintCamera();
};
function release(e) {
  if (drag?.id !== e.pointerId) return;
  drag = null;
  paper.classList.remove("dragging");
}
window.addEventListener("pointerup", release);
paper.onpointercancel = paper.onlostpointercapture = release;
window.onresize = () => {
  if (!active) render(seen);
};
q.oninput = () => {
  $("send").disabled = !!pending || !q.value.trim();
  if (q.value) freeze();
  else thaw();
};
q.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("ask").requestSubmit();
  }
};
document.onkeydown = (e) => {
  if (e.key === "Escape") {
    if (tools.open) {
      tools.open = false;
      $("more").focus();
    } else freeze();
  }
};
$("ask").onsubmit = (e) => {
  e.preventDefault();
  if (q.value.trim()) submit("ask", q.value);
};
$("retry").onclick = () => submit(retry.kind, retry.text);
$("closeLesson").onclick = () => {
  retry = null;
  submit("end");
};
async function openStage() {
  if (root.dataset.start === "yes") await submit("start");
  stream();
}
openStage();

// Per-tab geometry stays local even when several lessons share one browser.
function setupDock() {
  const dock = $("dock"),
    position = $("position"),
    header = document.querySelector("header");
  const stage = document.querySelector("main");
  const defaults = { edge: "bottom", extra: 0 };
  let state = JSON.parse(sessionStorage.getItem("dock") || "null") || {
    ...defaults,
  };
  function translateDock() {
    position.replaceChildren();
    const labels = {
      bottom: t("Abajo", "Bottom"),
      top: t("Arriba", "Top"),
      left: t("Izquierda", "Left"),
      right: t("Derecha", "Right"),
      free: t("Libre", "Free"),
      reset: t("Restablecer", "Reset"),
    };
    position.ariaLabel = t("Posición de la barra", "Bar position");
    for (const [key, label] of Object.entries(labels))
      position.add(new Option(t("Barra · ", "Bar · ") + label, key));
    position.value = state.edge;
    $("move").title = $("move").ariaLabel = t(
      "Arrastrá o usá las flechas para mover",
      "Drag or use arrow keys to move",
    );
    $("size").title = $("size").ariaLabel = t(
      "Cambiar tamaño con las flechas",
      "Resize with arrow keys",
    );
  }
  function language(lang) {
    root.lang = lang;
    translate();
    translateDock();
  }
  language(sessionStorage.language || root.lang);
  $("language").onclick = () => {
    sessionStorage.language = t("en", "es");
    language(sessionStorage.language);
  };
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  function layout() {
    const { edge } = state;
    const side = edge === "left" || edge === "right";
    const bounds = window.visualViewport;
    const W = bounds?.width || innerWidth,
      H = bounds?.height || innerHeight;
    const left = (bounds?.offsetLeft || 0) + 8,
      top = (bounds?.offsetTop || 0) + Math.min(header.offsetHeight, H / 4);
    const sideWidth = Math.min(366, W - 72);
    const width = Math.min(
      W - 16,
      Math.max(308, state.width ?? (side ? sideWidth : 1040)),
    );
    const compact = width < 800;
    const base = compact ? 98 : 58;
    const height = base + clamp(state.extra, 0, Math.min(240, H * 0.55 - base));
    const right = left + W - 16 - width,
      bottom = (bounds?.offsetTop || 0) + H - height - 12;
    const x = side
      ? edge === "left"
        ? left
        : right
      : edge === "free"
        ? clamp(state.x, left, right)
        : (left + right) / 2;
    // On a phone the side controls sit above the drawing, flush with the chosen edge.
    const above = edge === "top" || (side && W - width <= 400);
    const y =
      edge === "bottom"
        ? bottom
        : above
          ? top
          : edge === "free"
            ? clamp(state.y, top, bottom)
            : (top + bottom) / 2;
    dock.dataset.edge = edge;
    if (position.value !== edge && document.activeElement !== position)
      position.value = edge;
    dock.classList.toggle("compact", compact);
    Object.assign(dock.style, {
      width: width + "px",
      height: height + "px",
      left: x + "px",
      top: y + "px",
    });
    const reserve = height + 22 + "px";
    document.body.style.paddingBottom = edge === "bottom" ? reserve : "";
    stage.style.marginTop = above ? reserve : "";
    const space = W - width > 400 ? width + 14 + "px" : "";
    stage.style.marginLeft = edge === "left" ? space : "";
    stage.style.marginRight = edge === "right" ? space : "";
    // Fit the camera into the largest clear rectangle around a floating bar.
    let inset = "0px";
    if (edge === "free") {
      const rect = stage.getBoundingClientRect();
      const a = Math.max(0, y - rect.top - 12),
        b = Math.max(0, rect.bottom - y - height - 12);
      const c = Math.max(0, x - rect.left - 12),
        d = Math.max(0, rect.right - x - width - 12);
      const candidates = [
        [a * rect.width, [0, 0, rect.height - a, 0]],
        [b * rect.width, [rect.height - b, 0, 0, 0]],
        [c * rect.height, [0, rect.width - c, 0, 0]],
        [d * rect.height, [0, 0, 0, rect.width - d]],
      ];
      inset = candidates
        .sort((a, b) => b[0] - a[0])[0][1]
        .map((v) => Math.max(0, v) + "px")
        .join(" ");
    }
    paper.style.inset = inset;
    $("waiting").style.inset = inset;
    return { left, right, top, bottom, x, y, width, height, base };
  }
  function save() {
    layout();
    position.value = state.edge;
    sessionStorage.setItem("dock", JSON.stringify(state));
  }
  function pin(edge) {
    state =
      edge === "reset" ? { ...defaults } : { ...state, edge, width: undefined };
    if (edge === "free") {
      const rect = dock.getBoundingClientRect();
      Object.assign(state, { x: rect.x, y: rect.y, width: rect.width });
    }
    save();
  }
  $("resetDock").onclick = () => {
    pin("reset");
    tools.open = false;
    $("move").focus();
  };
  position.onchange = () => {
    pin(position.value);
    tools.open = false;
    $("move").focus();
  };
  const directions = {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "top",
    ArrowDown: "bottom",
  };
  let drag;
  for (const handle of [$("move"), $("size")]) {
    const resize = handle.id === "size";
    handle.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isPrimary || drag) return;
      drag = {
        ...layout(),
        startX: e.clientX,
        startY: e.clientY,
        original: { ...state },
      };
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove = (e) => {
      if (!drag || !handle.hasPointerCapture(e.pointerId)) return;
      const dx = e.clientX - drag.startX,
        dy = e.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      if (resize) {
        const factor =
          state.edge === "right"
            ? -1
            : ["top", "bottom"].includes(state.edge)
              ? 2
              : 1;
        state.width = clamp(drag.width + dx * factor, 308, innerWidth - 16);
        state.extra = clamp(
          drag.height - drag.base + dy * (state.edge === "bottom" ? -1 : 1),
          0,
          240,
        );
      } else
        Object.assign(state, {
          edge: "free",
          x: drag.x + dx,
          y: drag.y + dy,
          width: drag.width,
        });
      layout();
    };
    handle.onpointercancel = () => {
      if (drag) {
        state = drag.original;
        drag = null;
        layout();
      }
    };
    handle.onlostpointercapture = () => {
      if (!drag) return;
      if (drag.moved && !resize) {
        const { x, y, left, right, top, bottom } = layout();
        const dx = state.x - drag.x,
          dy = state.y - drag.y;
        if (y <= top + 16 && dy < 0) state.edge = "top";
        else if (y >= bottom - 16 && dy > 0) state.edge = "bottom";
        else if (
          Math.abs(dx) > Math.abs(dy) * 0.5 &&
          ((x <= left + 16 && dx < 0) || (x >= right - 16 && dx > 0))
        ) {
          state.edge = dx < 0 ? "left" : "right";
          state.width = Math.max(
            308,
            Math.min(state.width, 366, innerWidth - 72),
          );
        }
      }
      drag = null;
      save();
    };
    handle.onkeydown = (e) => {
      if (!Object.hasOwn(directions, e.key)) return;
      e.preventDefault();
      if (!resize) return pin(directions[e.key]);
      const { width, height, base } = layout();
      state.width = clamp(
        width + (e.key === "ArrowRight" ? 24 : e.key === "ArrowLeft" ? -24 : 0),
        308,
        innerWidth - 16,
      );
      state.extra = clamp(
        height -
          base +
          (e.key === "ArrowDown" ? 16 : e.key === "ArrowUp" ? -16 : 0),
        0,
        240,
      );
      save();
    };
    handle.onclick = (e) => {
      if (e.detail === 0) {
        e.stopPropagation();
        tools.open = true;
        position.focus();
      }
    };
  }
  window.addEventListener("resize", layout);
  window.visualViewport?.addEventListener("resize", layout);
  window.visualViewport?.addEventListener("scroll", layout);
  new ResizeObserver(layout).observe(header);
  new ResizeObserver(layout).observe(stage);
  new ResizeObserver(() => {
    render(active?.seq ?? seen);
  }).observe(paper);
  layout();
}
setupDock();
