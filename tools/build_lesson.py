#!/usr/bin/env python3
"""Assemble a lesson markdown file from a diagram spec + content file.

Usage:
  python3 tools/build_lesson.py tools/specs/<lesson>.json tools/content/<lesson>.json

content format:
{
  "title": "Design a Rate Limiter",
  "summary": "One-line summary shown in the outline.",
  "steps": [
    {"title": "Define the contract", "body": "markdown AFTER the step block..."},
    ...
  ]
}

The step block (alt/caption/src) is generated from the spec, so alt text
always matches the SVG aria-label.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gen_diagrams import aria_label  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
LESSONS = ROOT / "content" / "lessons"


def fence(body: str) -> str:
    # use a 4-backtick fence if the body contains triple backticks
    return "````" if "```" in body else "```"


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(1)
    spec = json.loads(Path(sys.argv[1]).read_text())
    content = json.loads(Path(sys.argv[2]).read_text())
    lesson = spec["lesson"]

    assert len(spec["steps"]) == len(content["steps"]), (
        f"step count mismatch: spec {len(spec['steps'])} vs content {len(content['steps'])}")

    out = [
        "---",
        f'title: "{content["title"]}"',
        f'summary: "{content["summary"]}"',
        "data:",
        "  original: true",
        "---",
        "",
    ]

    for spec_step, content_step in zip(spec["steps"], content["steps"]):
        assert spec_step["n"] == content_step.get("n", spec_step["n"])
        out.append(f'## {content_step["title"]}')
        out.append("")
        out.append("```step")
        out.append("diagram:")
        out.append("  type: svg")
        out.append(f'  alt: "{aria_label(spec_step)}"')
        caption = spec_step.get("caption", "")
        if caption:
            # quote when YAML would misread it (colons, leading special chars)
            needs_quote = ":" in caption or caption.startswith(('"', "'", "&", "*", "#"))
            if needs_quote:
                caption = caption.replace('"', '\\"')
                out.append(f'  caption: "{caption}"')
            else:
                out.append(f"  caption: {caption}")
        out.append(f'  src: diagrams/{lesson}/{spec_step["n"]}.svg')
        out.append("```")
        out.append("")
        body = content_step["body"].strip("\n")
        out.append(body)
        out.append("")

    dest = LESSONS / f"{lesson}.md"
    dest.write_text("\n".join(out))
    print(f"wrote {dest} ({len(spec['steps'])} steps)")


if __name__ == "__main__":
    main()
