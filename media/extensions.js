// Injects a top navigation bar inspired by designed-to-scale.vercel.app
// and promotes the step timeline to the bottom of the lesson view.
const TABS = [
  { id: "learn", label: "Learn", href: "#/" },
  { id: "practice", label: "Practice", href: "#/" },
  { id: "blueprints", label: "Blueprints", href: "#/" },
  { id: "cheatsheets", label: "Cheatsheets", href: "#/" },
];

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

export const pageTitle = undefined;

export async function onNavigate() {
  applyChrome();
}

// renderHome does not call onNavigate; the shell dispatches this on every route.
window.addEventListener("course-board:navigate", applyChrome);

function applyChrome() {
  ensureTopNav();
  // wait a frame so the lesson DOM exists
  requestAnimationFrame(() => {
    promoteStepTimeline();
    ensureTopNav();
  });
}
