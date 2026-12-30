#!/usr/bin/env python3
"""Generate hand-drawn-style whiteboard SVGs for design lessons.

Usage:
  python3 tools/gen_diagrams.py tools/specs/<lesson>.json

Spec format (JSON):
{
  "lesson": "design-rate-limiter",
  "steps": [
    {
      "n": 1,
      "caption": "The client calls the API; internals are not chosen yet.",
      "aria_extra": ["Internal design undecided."],
      "nodes": [
        {"id": 0, "col": 0, "row": 0, "name": "Client",
         "captions": ["Sends requests"], "state": "focus"},
        {"id": 1, "col": 1, "row": 0, "name": "API servers",
         "captions": ["Rate limit checks"], "state": "new",
         "notes": ["Stateless"]}
      ],
      "arrows": [
        {"from": 0, "to": 1, "label": "POST /orders", "offset": 0}
      ]
    }
  ]
}

Node state: "context" | "focus" | "new"  (new renders green + Added badge,
and is also marked active, matching the original diagrams).
Node cols: 0/1/2 -> x 60/422/784 ; rows: 0/1/2 -> y 36/260/484.
Optional node keys: "x"/"y" override the grid; "w"/"h" default 180/132.
Arrow "offset" shifts the line perpendicular by that many px (for pairs).
"""

import json
import math
import random
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public" / "diagrams"

COLS = {0: 60, 1: 422, 2: 784}
ROWS = {0: 36, 1: 260, 2: 484}
DEF_W, DEF_H = 180, 132
PAD_TOP, PAD_BOTTOM = 36, 36
CANVAS_W = 1024

STYLE = (
    '.node-stroke,.arrow-ink,.arrow-halo{fill:none;stroke-linecap:round;stroke-linejoin:round}\n'
    '.node-stroke{stroke:#383542;stroke-width:1.4}\n'
    '.node-paper{fill:#fffefa}\n'
    '.is-active .node-paper{fill:#e9e6ff}\n'
    '.is-active .node-stroke{stroke:#5140a0;stroke-width:1.9}\n'
    '.is-new .node-paper,.node-added rect{fill:#d9f4e6}\n'
    '.is-new .node-stroke,.node-added rect{stroke:#216342}\n'
    'text{font-family:system-ui,sans-serif}\n'
    '.node-added text{fill:#216342;font-size:12px;font-weight:750}\n'
    '.node-name{fill:#383542;font-size:20px;font-weight:650}\n'
    '.node-caption{fill:#383542;font-size:16px}\n'
    '.node-note{fill:#674110;font-size:16px;font-weight:650}\n'
    '.note-rule{stroke:#674110;stroke-dasharray:3 2}\n'
    '.arrow-halo{stroke:#fffefa;stroke-width:6}\n'
    '.arrow-ink{stroke:#5140a0;stroke-width:1.6}\n'
    '.arrow-label rect{fill:#fffefa;stroke:#5140a0;stroke-opacity:.22}\n'
    '.arrow-label text{fill:#5140a0;font-size:15px;font-weight:650}'
)


# ---------------------------------------------------------------- helpers

def esc(s: str) -> str:
    return (s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


def wrap(text: str, max_chars: int) -> list[str]:
    """Greedy word wrap."""
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = f"{cur} {w}".strip()
        if len(trial) <= max_chars or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def text_width(s: str, size: int) -> float:
    """Rough advance width for system-ui semibold."""
    return len(s) * size * 0.52


# ------------------------------------------------- hand-drawn primitives

def wobbly_rect(x, y, w, h, rng) -> str:
    """Excalidraw-style sketchy rectangle path (slight overshoot per side)."""
    def pt(px, py):
        return (px + rng.uniform(-1.2, 1.2), py + rng.uniform(-1.2, 1.2))

    def side(p0, p1, overshoot_end, overshoot_start):
        # direction
        dx, dy = p1[0] - p0[0], p1[1] - p0[1]
        L = math.hypot(dx, dy) or 1
        ux, uy = dx / L, dy / L
        s = (p0[0] - ux * overshoot_start, p0[1] - uy * overshoot_start)
        e = (p1[0] + ux * overshoot_end, p1[1] + uy * overshoot_end)
        # two control points with jitter
        c1 = (s[0] + dx * 0.33 + rng.uniform(-2, 2), s[1] + dy * 0.33 + rng.uniform(-2, 2))
        c2 = (s[0] + dx * 0.66 + rng.uniform(-2, 2), s[1] + dy * 0.66 + rng.uniform(-2, 2))
        se, ee = pt(*s), pt(*e)
        return (f"M{se[0]:.2f} {se[1]:.2f} "
                f"C{c1[0]:.2f} {c1[1]:.2f}, {c2[0]:.2f} {c2[1]:.2f}, {ee[0]:.2f} {ee[1]:.2f}")

    corners = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
    parts = []
    for i in range(4):
        a, b = corners[i], corners[(i + 1) % 4]
        # short overshoots at the start of each side (sketchy corners)
        parts.append(side(a, b, overshoot_end=rng.uniform(1.5, 4.5),
                          overshoot_start=rng.uniform(0.5, 3.0)))
    return " ".join(parts)


def boundary_point(cx, cy, hw, hh, ux, uy):
    """Point where a ray from the rect center exits the rect."""
    tx = hw / abs(ux) if abs(ux) > 1e-9 else math.inf
    ty = hh / abs(uy) if abs(uy) > 1e-9 else math.inf
    t = min(tx, ty)
    return cx + ux * t, cy + uy * t, t


def arrow_paths(start, end, rng) -> tuple[str, str, str]:
    """Return (halo d, main-ink d, arrowhead d) for a sketchy arrow."""
    sx, sy = start
    ex, ey = end
    dx, dy = ex - sx, ey - sy
    L = math.hypot(dx, dy) or 1
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux  # perpendicular

    halo = f"M{sx:.1f} {sy:.1f} L{ex:.1f} {ey:.1f}"

    # nearly-straight main stroke, drawn twice with tiny jitter (sketchy double pass)
    bow = min(1.5, L * 0.015)
    def pass_():
        b = bow
        c1 = (sx + dx * 0.3 + nx * b, sy + dy * 0.3 + ny * b)
        c2 = (sx + dx * 0.7 + nx * b * 0.7, sy + dy * 0.7 + ny * b * 0.7)
        jx, jy = rng.uniform(-0.8, 0.8), rng.uniform(-0.8, 0.8)
        return (f"M{sx + jx:.1f} {sy + jy:.1f} "
                f"C{c1[0]:.1f} {c1[1]:.1f}, {c2[0]:.1f} {c2[1]:.1f}, {ex:.1f} {ey:.1f}")
    main = pass_() + " " + pass_()

    # arrowhead: two curved flicks meeting at the tip
    back = 11.0
    def flick(sign):
        bx, by = -ux * back, -uy * back
        # rotate the back-vector by sign*28 degrees
        ang = math.radians(28 * sign)
        rx = bx * math.cos(ang) - by * math.sin(ang)
        ry = bx * math.sin(ang) + by * math.cos(ang)
        p = (ex + rx, ey + ry)
        # control point midway with slight curve toward the line
        c = (ex + rx * 0.55 + ux * 1.5, ey + ry * 0.55 + uy * 1.5)
        return p, c

    p1, c1 = flick(1)
    p2, c2 = flick(-1)
    head = (f"M{p1[0]:.1f} {p1[1]:.1f} C{c1[0]:.1f} {c1[1]:.1f}, "
            f"{c1[0]:.1f} {c1[1]:.1f}, {ex:.1f} {ey:.1f} "
            f"M{ex:.1f} {ey:.1f} C{c2[0]:.1f} {c2[1]:.1f}, "
            f"{c2[0]:.1f} {c2[1]:.1f}, {p2[0]:.1f} {p2[1]:.1f}")
    return halo, main, head


# ------------------------------------------------------------------ nodes

def layout_node(node) -> dict:
    """Compute rect + text lines for a node dict. Returns render info."""
    x = node.get("x", COLS[node.get("col", 0)])
    y = node.get("y", ROWS[node.get("row", 0)])
    w = node.get("w", DEF_W)
    h = node.get("h", DEF_H)

    names = node.get("name", "")
    if isinstance(names, str):
        name_lines = wrap(names, 15)
    else:
        name_lines = list(names)
    cap_lines = []
    for c in node.get("captions", []):
        cap_lines += wrap(c, 18)
    note_lines = []
    for n in node.get("notes", []):
        note_lines += wrap(n, 18)

    # vertical baseline math (matches original: 17px line step, 22 name->caption)
    deltas = []
    if len(name_lines) > 1:
        deltas += [17] * (len(name_lines) - 1)
    if cap_lines:
        deltas.append(22)
        if len(cap_lines) > 1:
            deltas += [17] * (len(cap_lines) - 1)
        if note_lines:
            deltas.append(7)   # to rule
            deltas.append(15)  # rule to first note
            if len(note_lines) > 1:
                deltas += [17] * (len(note_lines) - 1)
    total_delta = sum(deltas)
    ascent = 20  # first line is always a name
    # center the block: top = T - ascent, bottom = T + total_delta + 5
    T = h / 2 - (total_delta + 5 - ascent) / 2

    ys, cur = [], T
    for i, d in enumerate([0] + deltas):
        cur = T if i == 0 else cur + d
        ys.append(cur)

    return {
        "x": x, "y": y, "w": w, "h": h,
        "cx": x + w / 2, "cy": y + h / 2,
        "name_lines": name_lines, "cap_lines": cap_lines, "note_lines": note_lines,
        "ys": ys,
        "state": node.get("state", "context"),
        "id": node["id"],
    }


def render_node(info, rng) -> str:
    x, y, w, h = info["x"], info["y"], info["w"], info["h"]
    state = info["state"]
    cls = "board-node"
    if state in ("focus", "new"):
        cls += " is-active"
    if state == "new":
        cls += " is-new"

    parts = [f'<g class="{cls}" data-node="{info["id"]}">']
    x,y,w,h,cx,cy = info["x"], info["y"], info["w"], info["h"], info["cx"], info["cy"]
    depth = 10
    # ground shadow
    parts.append(f'      <ellipse class="node-shadow" cx="{cx + 4:.1f}" cy="{y + h + 8:.1f}" rx="{w/2 - 8:.1f}" ry="9" fill="rgba(29,27,24,0.14)"/>')
    # 3D extrusion (right + bottom faces)
    parts.append(f'      <path class="node-side node-side-r" d="M {x+w:.1f} {y:.1f} L {x+w+depth:.1f} {y+depth:.1f} L {x+w+depth:.1f} {y+h+depth:.1f} L {x+w:.1f} {y+h:.1f} Z" fill="#d4c8b4" stroke="#b8ac98" stroke-width="0.9"/>')
    parts.append(f'      <path class="node-side node-side-b" d="M {x:.1f} {y+h:.1f} L {x+w:.1f} {y+h:.1f} L {x+w+depth:.1f} {y+h+depth:.1f} L {x+depth:.1f} {y+h+depth:.1f} Z" fill="#ddd2c0" stroke="#b8ac98" stroke-width="0.9"/>')
    # top face
    parts.append(f'      <rect class="node-paper" x="{x}" y="{y}" width="{w}" height="{h}"/>'
                 f'<path class="node-stroke" d="{wobbly_rect(x, y, w, h, rng)}"/>')
    # top highlight
    parts.append(f'      <path class="node-highlight" d="M {x+3:.1f} {y+3:.1f} L {x+w-3:.1f} {y+3:.1f} L {x+w-14:.1f} {y+14:.1f} L {x+14:.1f} {y+14:.1f} Z" fill="rgba(255,255,255,0.42)"/>')

    cx = info["cx"]
    idx = 0
    ys = info["ys"]
    for i, line in enumerate(info["name_lines"]):
        parts.append(f'<text class="node-name" x="{cx}" y="{y + ys[idx]:.1f}" '
                     f'text-anchor="middle">{esc(line)}</text>')
        idx += 1
    for line in info["cap_lines"]:
        parts.append(f'<text class="node-caption" x="{cx}" y="{y + ys[idx]:.1f}" '
                     f'text-anchor="middle">{esc(line)}</text>')
        idx += 1
    if info["note_lines"]:
        # dashed rule above the notes, width follows the longest note line
        rule_y = y + ys[idx]
        longest = max(text_width(l, 16) for l in info["note_lines"]) + 16
        rw = min(w - 40, longest)
        parts.append(f'<path class="note-rule" d="M{cx - rw / 2:.1f} {rule_y:.1f}h{rw:.1f}"/>')
        idx += 1
        for line in info["note_lines"]:
            parts.append(f'<text class="node-note" x="{cx}" y="{y + ys[idx]:.1f}" '
                         f'text-anchor="middle">{esc(line)}</text>')
            idx += 1
    if state == "new":
        parts.append(f'\n\n      <g class="node-added" transform="translate({x + 12} {y - 8})">'
                     f'<rect width="58" height="18" y="-3" rx="3"/>'
                     f'<text x="29" y="10" text-anchor="middle">Added</text></g>')
    parts.append('    </g>')
    return "".join(parts)


# ----------------------------------------------------------------- arrows

def resolve_arrow(arrow, infos):
    """Compute start/end points for an arrow."""
    a = next(i for i in infos if i["id"] == arrow["from"])
    b = next(i for i in infos if i["id"] == arrow["to"])
    dx, dy = b["cx"] - a["cx"], b["cy"] - a["cy"]
    L = math.hypot(dx, dy) or 1
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux
    off = arrow.get("offset", 0)
    ox, oy = nx * off, ny * off

    ax, ay, _ = boundary_point(a["cx"], a["cy"], a["w"] / 2, a["h"] / 2, ux, uy)
    bx, by, _ = boundary_point(b["cx"], b["cy"], b["w"] / 2, b["h"] / 2, -ux, -uy)
    GAP = 5
    start = (ax + ux * GAP + ox, ay + uy * GAP + oy)
    end = (bx - ux * GAP + ox, by - uy * GAP + oy)
    return start, end


def label_svg(label, start, end) -> str:
    if not label:
        return ""
    tw = round(len(label) * 7.8, 1)
    rw = round(tw + 12.6, 1)
    rh = 22
    mx, my = (start[0] + end[0]) / 2, (start[1] + end[1]) / 2
    # sit the pill just above/beside the line, perpendicular to it
    dx, dy = end[0] - start[0], end[1] - start[1]
    L = math.hypot(dx, dy) or 1
    nx, ny = -dy / L, dx / L
    if ny > 0:  # prefer offsetting upward / leftward
        nx, ny = -nx, -ny
    dist = rh / 2 + 2 if abs(dy) < abs(dx) else rw / 2 + 6
    lx, ly = mx + nx * dist, my + ny * dist
    rx, ry = lx - rw / 2, ly - rh / 2
    return (f'<g class="arrow-label"><rect x="{rx:.1f}" y="{ry:.1f}" width="{rw}" '
            f'height="{rh}" rx="4"/><text x="{lx:.1f}" y="{ly + 5.5:.1f}" '
            f'text-anchor="middle" textLength="{tw}" lengthAdjust="spacingAndGlyphs">'
            f'{esc(label)}</text></g>')


# ------------------------------------------------------------ aria labels

def aria_label(step) -> str:
    infos = [layout_node(n) for n in step["nodes"]]
    by_id = {i["id"]: i for i in infos}
    pieces = []
    for n in step["nodes"]:
        info = by_id[n["id"]]
        state = n.get("state", "context")
        tag = {"context": "(context)", "focus": "(in focus)",
               "new": "(added) (in focus)"}[state]
        desc = " ".join(n.get("captions", []))
        notes = " ".join(n.get("notes", []))
        body = ". ".join(p for p in (desc, notes) if p)
        pieces.append(f'{n.get("name", "")} {tag}: {body}' if body
                      else f'{n.get("name", "")} {tag}')
    pieces += step.get("aria_extra", [])
    flows = [f'{by_id[a["from"]]["name_lines"][0] if False else node_name(step, a["from"])} '
             f'to {node_name(step, a["to"])}: {a["label"]}'
             for a in step.get("arrows", []) if a.get("label")]
    if flows:
        pieces.append("Flow: " + ". ".join(flows))
    return ". ".join(p for p in pieces if p) + "."


def node_name(step, nid):
    n = next(x for x in step["nodes"] if x["id"] == nid)
    name = n.get("name", "")
    if isinstance(name, list):
        return " ".join(name)
    return name


# ------------------------------------------------------------------ build

def build_step(step, lesson) -> str:
    infos = [layout_node(n) for n in step["nodes"]]
    max_y = max(i["y"] + i["h"] for i in infos)
    height = max_y + PAD_BOTTOM
    if height < 204:
        height = 204

    rng = random.Random(f'{lesson}-{step["n"]}')
    out = []
    out.append(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {CANVAS_W} {height}" '
        f'width="{CANVAS_W}" height="{height}" role="img" '
        f'aria-label="{esc(aria_label(step))}">'
    )
    out.append(f"<style>{STYLE}</style>")
    out.append('<g aria-hidden="true">')

    # arrows first (nodes paint over their ends)
    for arrow in step.get("arrows", []):
        start, end = resolve_arrow(arrow, infos)
        halo, main, head = arrow_paths(start, end, rng)
        out.append(f'<path class="arrow-halo" d="{halo}"/>')
        out.append(f'<path class="arrow-ink" d="{main}"/>')
        out.append(f'<path class="arrow-ink" d="{head}"/>')

    for info in infos:
        out.append(render_node(info, rng))

    for arrow in step.get("arrows", []):
        start, end = resolve_arrow(arrow, infos)
        svg = label_svg(arrow.get("label", ""), start, end)
        if svg:
            out.append(svg)

    out.append("</g></svg>")
    return "".join(out)


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(1)
    spec_path = Path(sys.argv[1])
    spec = json.loads(spec_path.read_text())
    lesson = spec["lesson"]
    dest = PUBLIC / lesson
    dest.mkdir(parents=True, exist_ok=True)
    for step in spec["steps"]:
        svg = build_step(step, lesson)
        (dest / f'{step["n"]}.svg').write_text(svg)
        print(f"wrote {dest / f'{step['n']}.svg'}  "
              f'(aria: {aria_label(step)[:80]}...)')


if __name__ == "__main__":
    main()
