// Injects a top navigation bar inspired by designed-to-scale.vercel.app
// and promotes the step timeline to the bottom of the lesson view.
// Also inlines lesson SVGs so boxes can pop in and packets can travel the arrows.
const TABS = [
  { id: "learn", label: "Learn", href: "#/" },
  { id: "practice", label: "Practice", href: "#/" },
  { id: "blueprints", label: "Blueprints", href: "#/" },
  { id: "cheatsheets", label: "Cheatsheets", href: "#/" },
];

const SVG_NS = "http://www.w3.org/2000/svg";
const PKT_SPEED = 150; // user units / second along the path
const SPAWN_EVERY = 1.15; // seconds between packets per path
const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function ensureTopNav() {
  if (document.getElementById("sdt-topnav")) return;
  const layout = document.querySelector(".layout");
  if (!layout) return;

  const nav = document.createElement("nav");
  nav.id = "sdt-topnav";
  nav.setAttribute("aria-label", "Primary");
  nav.innerHTML = `
    <a class="sdt-brand" href="#/" aria-label="System Design home">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <rect x="3" y="3" width="7" height="7" rx="1.5"/>
        <rect x="14" y="3" width="7" height="7" rx="1.5"/>
        <rect x="3" y="14" width="7" height="7" rx="1.5"/>
        <path d="M14 17.5h7M17.5 14v7"/>
      </svg>
      <strong>System Design</strong>
    </a>
    <div class="sdt-tabs" role="list">
      ${TABS.map(
        (t, i) =>
          `<a role="listitem" class="sdt-tab${i === 0 ? " is-active" : ""}" href="${t.href}" data-tab="${t.id}">${t.label}</a>`,
      ).join("")}
    </div>
    <div class="sdt-top-right">
      <span class="sdt-credit">inspired by <b>designed-to-scale</b></span>
      <span class="sdt-theme-slot"></span>
    </div>
  `;
  layout.prepend(nav);
  // move the theme select into the top nav
  const theme = document.querySelector(".theme-control");
  const slot = nav.querySelector(".sdt-theme-slot");
  if (theme && slot && theme.parentElement !== slot) slot.appendChild(theme);

  nav.addEventListener("click", event => {
    const tab = event.target.closest(".sdt-tab");
    if (!tab) return;
    nav.querySelectorAll(".sdt-tab").forEach(el => el.classList.remove("is-active"));
    tab.classList.add("is-active");
  });
}

function promoteStepTimeline() {
  const lesson = document.getElementById("lesson");
  if (!lesson) return;
  const steps = lesson.querySelector(".steps");
  if (!steps) return;
  steps.classList.add("steps--timeline");
  const footer = lesson.querySelector(".lesson-footer");
  if (footer && steps.nextElementSibling !== footer) {
    footer.parentElement.insertBefore(steps, footer);
  }
}

/* ——— diagram hydration + motion ——— */

const stageStates = new WeakMap(); // stage element → { raf, packets, timers, paths }
const activeStages = new Set(); // stages with a running motion loop
let motionRaf = 0;

async function hydrateDiagrams() {
  const imgs = [...document.querySelectorAll(".diagram img.cb-image")];
  await Promise.all(
    imgs.map(async img => {
      const src = img.getAttribute("src") || "";
      if (!src.endsWith(".svg")) return;
      if (img.dataset.sdtInlined === "1") return;
      try {
        const res = await fetch(src);
        if (!res.ok) return;
        const text = await res.text();
        if (!text.includes("<svg")) return;
        const stage = document.createElement("div");
        stage.className = "sdt-stage";
        stage.setAttribute("role", "img");
        stage.setAttribute("aria-label", img.alt || "");
        stage.innerHTML = text;
        const svg = stage.querySelector("svg");
        if (!svg) return;
svg.removeAttribute("width");
        svg.removeAttribute("height");
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        // remove the SVG’s internal <style> so our CSS (fonts, 3D, palette) takes over
        svg.querySelector("style")?.remove();
        img.replaceWith(stage);
        img.dataset.sdtInlined = "1";
      } catch {
        /* keep the plain <img> if fetch fails */
      }
    }),
  );
}

function ensurePacketLayer(svg) {
  let layer = svg.querySelector(":scope > .sdt-packets");
  if (!layer) {
    layer = document.createElementNS(SVG_NS, "g");
    layer.setAttribute("class", "sdt-packets");
    layer.setAttribute("aria-hidden", "true");
    svg.appendChild(layer);
  }
  return layer;
}

function ensureLegend(stage) {
  if (stage.querySelector(":scope > .sdt-legend")) return;
  const legend = document.createElement("div");
  legend.className = "sdt-legend";
  legend.setAttribute("aria-hidden", "true");
  legend.innerHTML = `
    <span class="sdt-lg--req"><i></i>request</span>
    <span class="sdt-lg--res"><i></i>response</span>
  `;
  stage.appendChild(legend);
}

/** Arrow centre-lines: the halo path is a clean start→end stroke. */
function collectPaths(svg) {
  return [...svg.querySelectorAll(".arrow-halo")].map(el => ({
    el,
    len: el.getTotalLength(),
  }));
}

function armNodeEnter(svg) {
  const nodes = [...svg.querySelectorAll(".board-node")];
  nodes.forEach((node, i) => {
    node.style.setProperty("--sdt-i", String(i));
    // restart the CSS animation
    node.classList.remove("is-enter");
    void node.getBoundingClientRect();
    node.classList.add("is-enter");
  });
}

function burst(layer, x, y, kind) {
  const g = document.createElementNS(SVG_NS, "g");
  g.setAttribute("class", `sdt-fx sdt-fx--${kind}`);
  g.setAttribute("transform", `translate(${x} ${y})`);
  const ring = document.createElementNS(SVG_NS, "circle");
  ring.setAttribute("r", "5");
  ring.setAttribute("class", "sdt-fx-ring");
  g.appendChild(ring);
  layer.appendChild(g);
  setTimeout(() => g.remove(), 750);
}

function flashNode(svg, x, y) {
  const ctm = svg.getScreenCTM();
  if (!ctm) return;
  const pt = new DOMPoint(x, y).matrixTransform(ctm);
  for (const node of svg.querySelectorAll(".board-node")) {
    const rect = node.getBoundingClientRect();
    if (
      pt.x >= rect.left &&
      pt.x <= rect.right &&
      pt.y >= rect.top &&
      pt.y <= rect.bottom
    ) {
      node.classList.remove("is-hit");
      void node.getBoundingClientRect();
      node.classList.add("is-hit");
      setTimeout(() => node.classList.remove("is-hit"), 520);
      return;
    }
  }
}

function spawnPacket(state, path) {
  const { layer } = state;
  const g = document.createElementNS(SVG_NS, "g");
  g.setAttribute("class", "sdt-pkt sdt-pkt--req");
  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("r", "4.3");
  g.appendChild(circle);
  layer.appendChild(g);
  state.packets.push({
    path,
    el: g,
    dist: 0,
    back: false,
    dwell: 0,
    speed: 0.85 + Math.random() * 0.4,
  });
}

function stepPackets(state, dt) {
  const { svg, layer, paths } = state;

  for (const path of paths) {
    path.acc = (path.acc ?? Math.random() * SPAWN_EVERY) + dt;
    if (path.acc >= SPAWN_EVERY) {
      path.acc = 0;
      spawnPacket(state, path);
    }
  }

  const HEAD = 10; // keep the dot off the arrowhead / node edge
  const alive = [];
  for (const p of state.packets) {
    if (p.dwell > 0) {
      p.dwell -= dt;
      if (p.dwell > 0) {
        alive.push(p);
        continue;
      }
      p.el.style.opacity = "1";
      if (p.back) p.el.classList.replace("sdt-pkt--req", "sdt-pkt--res");
    }

    const { el, path } = p;
    const span = Math.max(1, path.len - 2 * HEAD);
    p.dist += PKT_SPEED * p.speed * dt;

    if (!p.back && p.dist >= span) {
      const pt = path.el.getPointAtLength(path.len - HEAD);
      burst(layer, pt.x, pt.y, "req");
      flashNode(svg, pt.x, pt.y);
      p.back = true;
      p.dist = 0;
      p.dwell = 0.14;
      el.style.opacity = "0";
      alive.push(p);
      continue;
    }
    if (p.back && p.dist >= span) {
      const pt = path.el.getPointAtLength(HEAD);
      burst(layer, pt.x, pt.y, "res");
      el.remove();
      continue;
    }

    const along = p.back ? path.len - HEAD - p.dist : HEAD + p.dist;
    const pt = path.el.getPointAtLength(Math.max(0, Math.min(path.len, along)));
    el.setAttribute("transform", `translate(${pt.x} ${pt.y})`);
    alive.push(p);
  }
  state.packets = alive;
}

function startStageMotion(stage) {
  if (stageStates.has(stage)) return;
  const svg = stage.querySelector("svg");
  if (!svg) return;

  armNodeEnter(svg);

  if (reducedMotion()) {
    stageStates.set(stage, { packets: [], paths: [], layer: null, svg, static: true });
    return;
  }

  ensureLegend(stage);
  const layer = ensurePacketLayer(svg);
  const paths = collectPaths(svg);
  // no arrows → boxes only
  const state = { svg, layer, paths, packets: [], static: paths.length === 0 };
  stageStates.set(stage, state);
  if (state.static) return;
  activeStages.add(stage);
  ensureMotionLoop();
}

function stopStageMotion(stage) {
  const state = stageStates.get(stage);
  if (!state) return;
  for (const p of state.packets) p.el.remove();
  state.layer?.querySelectorAll(".sdt-fx").forEach(el => el.remove());
  activeStages.delete(stage);
  stageStates.delete(stage);
}

function ensureMotionLoop() {
  if (motionRaf) return;
  let last = performance.now();
  const tick = now => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    let live = false;
    for (const stage of [...activeStages]) {
      const state = stageStates.get(stage);
      if (!state || state.static) {
        activeStages.delete(stage);
        continue;
      }
      if (!stage.isConnected || stage.closest("[hidden]")) {
        stopStageMotion(stage);
        continue;
      }
      stepPackets(state, dt);
      live = true;
    }
    motionRaf = live ? requestAnimationFrame(tick) : 0;
  };
  motionRaf = requestAnimationFrame(tick);
}

function syncDiagramMotion() {
  const stages = [...document.querySelectorAll(".diagram .sdt-stage")];
  for (const stage of stages) {
    const hidden = Boolean(stage.closest("[hidden]"));
    if (hidden) {
      stopStageMotion(stage);
    } else {
      startStageMotion(stage);
    }
  }
}

// debug hook for headless verification
window.__sdt = {
  stages: () => [...activeStages].map(el => {
    const s = stageStates.get(el);
    return {
      hidden: !!el.closest("[hidden]"),
      static: s?.static,
      paths: s?.paths?.length ?? 0,
      pathLens: s?.paths?.map(p => Math.round(p.len)) ?? [],
      packets: s?.packets?.length ?? 0,
      raf: motionRaf,
    };
  }),
};

export const pageTitle = undefined;

export async function onNavigate() {
  applyChrome();
}

// renderHome does not call onNavigate; the shell dispatches this on every route.
window.addEventListener("course-board:navigate", applyChrome);

async function applyChrome() {
  ensureTopNav();
  // wait a frame so the lesson DOM exists
  requestAnimationFrame(async () => {
    promoteStepTimeline();
    ensureTopNav();
    await hydrateDiagrams();
    syncDiagramMotion();
  });
}
