#!/usr/bin/env python3
"""Draw the README comparison chart from a JSON spec.

    python3 scripts/build_chart.py spec.json out/name [--root REPO] [--no-png]

Writes out/name.svg (dark), out/name-light.svg and, when rsvg-convert is
installed, a 2x PNG of each. The spec must name the data file the numbers
came from; the build stops when that file does not exist under --root.
Standard library only.
Copied unchanged (2026-12-13) from the readme-showcase skill's scripts/build_chart.py, so that the 2.4 chart can be redrawn from this repository.
"""
import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path
from xml.sax.saxutils import escape

W, H = 1200, 675
BASE_Y, TOP_Y, BAR_W = 540, 230, 150
THEMES = {
    "dark": {"bg": "#0D1117", "text": "#E6EDF3", "soft": "#C9D1D9", "grey": "#8B949E", "before": "#6B7280", "foot": "#6E7681"},
    "light": {"bg": "#FFFFFF", "text": "#1F2328", "soft": "#424A53", "grey": "#656D76", "before": "#8C959F", "foot": "#656D76"},
}
SANS = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"


def fail(message):
    sys.exit(f"build_chart: {message}")


def check(spec, root):
    for key in ("title", "unit", "bars", "source", "measured", "setup"):
        if not spec.get(key):
            fail(f"spec is missing '{key}'")
    if len(spec["title"]) != 2:
        fail("'title' needs two lines: the fixed setup, then the payoff")
    bars = spec["bars"]
    if not 2 <= len(bars) <= 3:
        fail("one comparison: 2 or 3 bars")
    roles = [bar.get("role") for bar in bars]
    if roles.count("before") != 1 or roles.count("after") != 1:
        fail("exactly one bar has role 'before' and one has role 'after'")
    for bar in bars:
        if "label" not in bar or not isinstance(bar.get("value"), (int, float)):
            fail("each bar needs 'label' and a numeric 'value'")
    if any(bar.get("note") and bar.get("role") != "before" for bar in bars):
        fail("only the 'before' bar takes a 'note'; the 'after' bar already has the hero number")
    costs = [bool(bar.get("cost")) for bar in bars]
    if any(costs) and not all(costs):
        fail("give 'cost' for every bar or for none: before and after come from the same run")
    if not (root / spec["source"]).is_file():
        fail(f"source file not found: {spec['source']} (looked under {root})")
    for line in spec["title"]:
        if len(line) * 22 > W - 120:
            fail(f"title line too long for the canvas: {line!r}")
    foot = footer(spec)
    if len(foot) * 7 > W - 300:
        fail(f"provenance line too long ({len(foot)} chars); shorten 'setup'")


def footer(spec):
    return f"{spec['setup']} · {spec['measured']} · {spec['source']}"


def draw(spec, theme):
    c = THEMES[theme]
    accent = spec.get("accent_light" if theme == "light" else "accent") or spec.get("accent", "#F2A420")
    dark = theme == "dark"
    font = spec.get("font", "Patrick Hand")
    top = spec.get("max") or max(bar["value"] for bar in spec["bars"])
    glow = ' filter="url(#glow)"' if dark else ""
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-label="{escape(spec.get("alt", " ".join(spec["title"])), {chr(34): "&quot;"})}">',
        "<defs>",
        '<filter id="rough" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="n"/>'
        '<feDisplacementMap in="SourceGraphic" in2="n" scale="5" xChannelSelector="R" yChannelSelector="G"/></filter>',
        '<filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="10" result="b"/>'
        '<feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>',
    ]
    for name, colour in (("after", accent), ("before", c["before"]), ("other", c["text"])):
        out.append(
            f'<pattern id="hatch-{name}" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(-40)">'
            f'<line x1="0" y1="0" x2="0" y2="12" stroke="{colour}" stroke-width="4"/></pattern>'
        )
    out.append(
        f'<radialGradient id="bgGlow" cx="50%" cy="60%" r="55%"><stop offset="0" stop-color="{accent}" stop-opacity="0.10"/>'
        f'<stop offset="1" stop-color="{accent}" stop-opacity="0"/></radialGradient>'
    )
    out.append("</defs>")
    out.append(f'<rect width="{W}" height="{H}" fill="{c["bg"]}"/>')
    if dark:
        out.append(f'<rect width="{W}" height="{H}" fill="url(#bgGlow)"/>')
    out.append(f"<g font-family=\"'{font}', 'Patrick Hand', 'Caveat', cursive\">")
    out.append(f'<text x="60" y="78" font-size="40" font-weight="700" fill="{c["text"]}">{escape(spec["title"][0])}</text>')
    out.append(f'<text x="60" y="128" font-size="40" font-weight="700" fill="{accent}"{glow}>{escape(spec["title"][1])}</text>')

    left, right = 140, W - 80
    out.append('<g filter="url(#rough)" stroke-linecap="round">')
    out.append(f'<line x1="{left}" y1="{BASE_Y}" x2="{right}" y2="{BASE_Y}" stroke="{c["text"]}" stroke-width="3"/>')
    out.append(f'<line x1="{left}" y1="{BASE_Y}" x2="{left}" y2="{TOP_Y - 15}" stroke="{c["text"]}" stroke-width="3"/>')
    slot = (right - left) / len(spec["bars"])
    placed = []
    for i, bar in enumerate(spec["bars"]):
        role = bar.get("role", "other")
        colour = {"after": accent, "before": c["before"]}.get(role, c["text"])
        x = left + slot * i + (slot - BAR_W) / 2
        height = round((BASE_Y - TOP_Y) * bar["value"] / top) if top else 0
        if height <= 0:  # a zero is a ghost of the missing bar, not an empty space
            out.append(f'<rect x="{x:.0f}" y="{TOP_Y}" width="{BAR_W}" height="{BASE_Y - TOP_Y}" fill="none" stroke="{colour}" stroke-width="2" stroke-dasharray="10 10"/>')
        else:
            out.append(f'<rect x="{x:.0f}" y="{BASE_Y - height}" width="{BAR_W}" height="{height}" fill="url(#hatch-{role})" stroke="{colour}" stroke-width="4"/>')
        placed.append((bar, role, colour, x + BAR_W / 2, BASE_Y - height))
    out.append("</g>")

    out.append(f'<text x="{left - 22}" y="{TOP_Y + 6}" font-size="18" fill="{c["grey"]}" text-anchor="end">{top:g}</text>')
    out.append(f'<text x="{left - 22}" y="{BASE_Y + 6}" font-size="18" fill="{c["grey"]}" text-anchor="end">0</text>')
    out.append(f'<text transform="translate(70 {(BASE_Y + TOP_Y) // 2}) rotate(-90)" font-size="18" fill="{c["grey"]}" text-anchor="middle">{escape(spec["unit"])}</text>')

    for bar, role, colour, cx, y in placed:
        shown = escape(str(bar.get("display", f'{bar["value"]:g}')))
        if role == "after":  # the hero number
            out.append(f'<text x="{cx:.0f}" y="{y - 18:.0f}" font-size="48" font-weight="700" fill="{colour}" text-anchor="middle"{glow}>{shown}</text>')
        else:
            out.append(f'<text x="{cx:.0f}" y="{y - 14:.0f}" font-size="26" font-weight="700" fill="{c["grey"] if role == "before" else colour}" text-anchor="middle">{shown}</text>')
        out.append(f'<text x="{cx:.0f}" y="{BASE_Y + 36}" font-size="22" fill="{accent if role == "after" else c["soft"]}" text-anchor="middle">{escape(bar["label"])}</text>')
        if bar.get("cost"):
            out.append(f'<text x="{cx:.0f}" y="{BASE_Y + 60}" font-size="15" fill="{c["grey"]}" text-anchor="middle">{escape(bar["cost"])}</text>')
        if bar.get("note"):  # one handwritten note with an arrow, above the value
            lines = str(bar["note"]).split("\n")[:2]
            ny = y - 84 - 26 * (len(lines) - 1)
            for n, line in enumerate(lines):
                out.append(f'<text x="{cx:.0f}" y="{ny + 26 * n:.0f}" font-size="21" fill="{c["soft"]}" text-anchor="middle">{escape(line)}</text>')
            out.append(f'<path d="M {cx - 4:.0f} {y - 74:.0f} C {cx - 12:.0f} {y - 64:.0f}, {cx + 8:.0f} {y - 58:.0f}, {cx:.0f} {y - 46:.0f}" fill="none" stroke="{c["soft"]}" stroke-width="2.5"/>')
            out.append(f'<path d="M {cx - 8:.0f} {y - 55:.0f} L {cx:.0f} {y - 44:.0f} L {cx + 9:.0f} {y - 54:.0f}" fill="none" stroke="{c["soft"]}" stroke-width="2.5" stroke-linejoin="round"/>')
    out.append("</g>")

    out.append(f'<text x="60" y="652" font-family="{SANS}" font-size="13" fill="{c["foot"]}">{escape(footer(spec))}</text>')
    mark = spec.get("wordmark")
    if mark:
        out.append(f'<text x="{W - 60}" y="652" font-family="{SANS}" font-size="20" font-weight="800" fill="{c["text"]}" text-anchor="end">{escape(mark[0])}<tspan fill="{accent}">{escape(mark[1]) if len(mark) > 1 else ""}</tspan></text>')
    out.append("</svg>")
    return "\n".join(out) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("spec")
    parser.add_argument("out", help="output path without extension")
    parser.add_argument("--root", default=".", help="repository root that 'source' is relative to")
    parser.add_argument("--no-png", action="store_true")
    args = parser.parse_args()

    spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
    check(spec, Path(args.root))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    written = []
    for theme, suffix in (("dark", ""), ("light", "-light")):
        svg = out.with_name(out.name + suffix + ".svg")
        svg.write_text(draw(spec, theme), encoding="utf-8")
        written.append(svg)
    print("wrote " + ", ".join(str(p) for p in written))

    if args.no_png:
        return
    if not shutil.which("rsvg-convert"):
        print("PNG skipped: rsvg-convert not found (brew install librsvg / apt install librsvg2-bin)")
        return
    font = spec.get("font", "Patrick Hand")
    if shutil.which("fc-list"):
        listed = subprocess.run(["fc-list", font], capture_output=True, text=True).stdout.strip()
        if not listed:
            print(f"WARNING: font '{font}' is not installed here; the PNG falls back to another font. Install it, rebuild, then publish.")
    for svg in written:
        png = svg.with_suffix(".png")
        subprocess.run(["rsvg-convert", "-w", str(W * 2), str(svg), "-o", str(png)], check=True)
        print(f"wrote {png}")


if __name__ == "__main__":
    main()
