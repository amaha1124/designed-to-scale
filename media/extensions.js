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
        decorateStage(svg);
        img.replaceWith(stage);
        img.dataset.sdtInlined = "1";
      } catch {
        /* keep the plain <img> if fetch fails */
      }
    }),
  );
}

function decorateStage(svg) {
  svg.classList.add("sdt-svg");
  // floor grid (isometric-feel backdrop)
  let defs = svg.querySelector("defs");
  if (!defs) { defs = document.createElementNS(SVG_NS, "defs"); svg.insertBefore(defs, svg.firstChild); }
  if (!svg.querySelector("#sdt-iso-grid")) {
    const pat = document.createElementNS(SVG_NS, "pattern");
    pat.setAttribute("id", "sdt-iso-grid");
    pat.setAttribute("patternUnits", "userSpaceOnUse");
    pat.setAttribute("width", "56"); pat.setAttribute("height", "28");
    pat.setAttribute("patternTransform", "skewX(-30)");
    const p1 = document.createElementNS(SVG_NS, "path");
    p1.setAttribute("d", "M 56 0 L 0 0 0 28"); p1.setAttribute("fill","none");
    p1.setAttribute("stroke","rgba(120,108,90,0.16)"); p1.setAttribute("stroke-width","0.8");
    const p2 = document.createElementNS(SVG_NS, "path");
    p2.setAttribute("d", "M 28 0 L 28 28"); p2.setAttribute("fill","none");
    p2.setAttribute("stroke","rgba(120,108,90,0.08)"); p2.setAttribute("stroke-width","0.6");
    pat.appendChild(p1); pat.appendChild(p2); defs.appendChild(pat);
  }
  if (!svg.querySelector(".sdt-floor")) {
    const vb = (svg.getAttribute("viewBox")||"0 0 1024 600").split(/[\s,]+/).map(Number);
    const [x,y,w,h] = vb.length===4 ? vb : [0,0,1024,600];
    const floor = document.createElementNS(SVG_NS, "rect");
    floor.setAttribute("class","sdt-floor");
    floor.setAttribute("x", String(x-40)); floor.setAttribute("y", String(y-40));
    floor.setAttribute("width", String(w+80)); floor.setAttribute("height", String(h+80));
    floor.setAttribute("fill","url(#sdt-iso-grid)");
    floor.setAttribute("opacity","0.9");
    const first = svg.firstChild;
    // insert after defs
    const after = defs.nextSibling;
    svg.insertBefore(floor, after);
  }
  // node depth: shadow + top highlight
  for (const node of svg.querySelectorAll(".board-node")) {
    if (node.querySelector(".sdt-node-shadow, .node-shadow, .node-side")) continue;
    const paper = node.querySelector(".node-paper");
    if (!paper) continue;
    // get geometry
    let x=+paper.getAttribute("x")||0, y=+paper.getAttribute("y")||0, w=+paper.getAttribute("width")||180, h=+paper.getAttribute("height")||120;
    const shadow = document.createElementNS(SVG_NS, "ellipse");
    shadow.setAttribute("class","sdt-node-shadow");
    shadow.setAttribute("cx", String(x + w/2 + 4));
    shadow.setAttribute("cy", String(y + h + 7));
    shadow.setAttribute("rx", String(w/2 - 6));
    shadow.setAttribute("ry", "10");
    shadow.setAttribute("fill","rgba(29,27,24,0.16)");
    node.insertBefore(shadow, node.firstChild);
    // side face (fake 3d extrusion)
    const side = document.createElementNS(SVG_NS, "path");
    const d = 7;
    side.setAttribute("class","sdt-node-side");
    side.setAttribute("d", `M ${x} ${y+h} L ${x+w} ${y+h} L ${x+w+d} ${y+h+d} L ${x+d} ${y+h+d} Z`);
    side.setAttribute("fill","#d8cdbb");
    side.setAttribute("stroke","#b8ac98");
    side.setAttribute("stroke-width","0.8");
    node.insertBefore(side, paper.nextSibling);
    // right side
    const sideR = document.createElementNS(SVG_NS, "path");
    sideR.setAttribute("class","sdt-node-side");
    sideR.setAttribute("d", `M ${x+w} ${y} L ${x+w+d} ${y+d} L ${x+w+d} ${y+h+d} L ${x+w} ${y+h} Z`);
    sideR.setAttribute("fill","#cec1ad");
    sideR.setAttribute("stroke","#b8ac98");
    sideR.setAttribute("stroke-width","0.8");
    node.insertBefore(sideR, paper.nextSibling);
    // top highlight
    const hi = document.createElementNS(SVG_NS, "path");
    hi.setAttribute("class","sdt-node-highlight");
    hi.setAttribute("d", `M ${x+2} ${y+2} L ${x+w-2} ${y+2} L ${x+w-10} ${y+12} L ${x+10} ${y+12} Z`);
    hi.setAttribute("fill","rgba(255,255,255,0.45)");
    node.appendChild(hi);
  }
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
  const svg = stage.querySelector("svg");
  if (!svg) return;
  if (stageStates.has(stage)) return;

  armNodeEnter(svg); // drop-in once when a step becomes visible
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

let chromeQueued = false;

export async function onNavigate() {
  scheduleChrome();
}

// renderHome does not call onNavigate; the shell dispatches this on every route.
window.addEventListener("course-board:navigate", scheduleChrome);

function scheduleChrome() {
  if (chromeQueued) return;
  chromeQueued = true;
  requestAnimationFrame(async () => {
    chromeQueued = false;
    await applyChrome();
  });
}

async function applyChrome() {
  ensureTopNav();
  promoteStepTimeline();
  await hydrateDiagrams();
  syncDiagramMotion();
}
