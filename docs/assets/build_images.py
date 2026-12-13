#!/usr/bin/env python3
"""Draw the DataKable logo and the "how it works" diagram, each in a dark and a light theme.

    python3 docs/assets/build_images.py

Writes logo.svg (the mark on its own tile), logo-dark.svg / logo-light.svg (mark and
wordmark), how-it-works-dark.svg / how-it-works-light.svg and, when rsvg-convert is installed,
a 2x PNG of each. Pages show the PNGs: an SVG in <img> loads no fonts of its own. The rows,
the steps, the removed row and the diagnostic in the diagram are read from how-it-works.json,
the run of docs/examples/see-it-work.mjs; packages/datakable/src/see-it-work.test.ts checks the
file and the SVGs against a run of the script. The diagram shows no measurement. Standard library
only.
"""
import json
import shutil
import subprocess
from pathlib import Path

OUT = Path(__file__).resolve().parent
RUN = json.loads((OUT / "how-it-works.json").read_text(encoding="utf-8"))
SANS = "'Helvetica Neue', Helvetica, Arial, sans-serif"
MONO = "Menlo, Consolas, 'DejaVu Sans Mono', monospace"
# The accent is the blue of the 2.3 hero chart (scripts/readme-hero.mjs).
THEMES = {
    "dark": {
        "bg": "#0D1117", "panel": "#161B22", "line": "#30363D", "text": "#E6EDF3",
        "soft": "#C9D1D9", "grey": "#8B949E", "accent": "#4493F8", "on_accent": "#0D1117",
        "warn": "#F0883E",
    },
    "light": {
        "bg": "#FFFFFF", "panel": "#F6F8FA", "line": "#D0D7DE", "text": "#1F2328",
        "soft": "#424A53", "grey": "#656D76", "accent": "#0969DA", "on_accent": "#FFFFFF",
        "warn": "#BC4C00",
    },
}


def mark(x, y, size, frame, accent, cell):
    """The mark: a table whose header is the accent, with one row picked out by a tick."""
    s = size / 96
    return (
        f'<g transform="translate({x} {y}) scale({s:.4f})">'
        f'<rect x="12" y="14" width="72" height="68" rx="12" fill="none" stroke="{frame}" stroke-width="6"/>'
        f'<path d="M12 36 V26 a12 12 0 0 1 12 -12 H72 a12 12 0 0 1 12 12 V36 Z" fill="{accent}"/>'
        f'<rect x="22" y="45" width="20" height="6" rx="3" fill="{cell}" opacity="0.85"/>'
        f'<rect x="22" y="62" width="14" height="6" rx="3" fill="{cell}" opacity="0.5"/>'
        f'<rect x="50" y="45" width="24" height="6" rx="3" fill="{cell}" opacity="0.5"/>'
        f'<path d="M51 65 l6 6 l13 -13" fill="none" stroke="{accent}" stroke-width="6" '
        'stroke-linecap="round" stroke-linejoin="round"/>'
        "</g>"
    )


def svg(width, height, body, label):
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}" role="img" aria-label="{label}">{body}</svg>\n'
    )


def logo_tile():
    t = THEMES["dark"]
    body = f'<rect width="96" height="96" rx="20" fill="{t["bg"]}"/>' + mark(
        8, 8, 80, t["text"], t["accent"], t["text"]
    )
    return svg(96, 96, body, "DataKable logo")


def logo_wide(theme):
    t = THEMES[theme]
    word = (
        f'<text x="108" y="66" font-family="{SANS}" font-size="56" font-weight="700" '
        f'letter-spacing="-0.5" fill="{t["text"]}">Data<tspan fill="{t["accent"]}">Kable</tspan></text>'
    )
    return svg(420, 96, mark(0, 0, 96, t["text"], t["accent"], t["text"]) + word, "DataKable")


def text(x, y, value, size, fill, weight=400, anchor="start", family=SANS):
    return (
        f'<text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" '
        f'text-anchor="{anchor}" fill="{fill}">{value}</text>'
    )


def arrow(t, x1, x2, y):
    return (
        f'<path d="M{x1} {y} H{x2 - 10}" stroke="{t["grey"]}" stroke-width="2.5" fill="none"/>'
        f'<path d="M{x2 - 12} {y - 7} L{x2} {y} L{x2 - 12} {y + 7} Z" fill="{t["grey"]}"/>'
    )


def panel(t, x, y, w, h, stroke=None, fill=None):
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{fill or t["panel"]}" '
        f'stroke="{stroke or t["line"]}" stroke-width="2"/>'
    )


def how_it_works(theme):
    t = THEMES[theme]
    W, H = 1200, 520
    b = [f'<rect width="{W}" height="{H}" fill="{t["bg"]}"/>']
    b.append(text(40, 52, "One call. Every row accounted for.", 30, t["text"], 700))
    b.append(text(40, 84, RUN["call"], 17, t["grey"], family=MONO))

    # Your rows
    b.append(panel(t, 40, 120, 270, 230))
    b.append(text(60, 152, "Your rows", 18, t["text"], 700))
    removed, dup = RUN["removed"]["key"], RUN["diagnostic"]["key"]
    rows = [
        (r["key"], r["name"], r["city"], "out" if r["key"] == removed else "dup" if r["key"] == dup else None)
        for r in RUN["rows_in"]
    ]
    for i, (key, name, city, flag) in enumerate(rows):
        y = 190 + i * 38
        colour = t["warn"] if flag == "dup" else t["soft"]
        b.append(text(60, y, key, 17, colour, 700 if flag == "dup" else 400, family=MONO))
        b.append(text(88, y, name, 17, t["grey"] if flag == "out" else t["soft"], family=MONO))
        b.append(text(160, y, city, 17, t["grey"] if flag == "out" else t["soft"], family=MONO))

    # The pipeline
    b.append(arrow(t, 318, 362, 235))
    b.append(panel(t, 370, 120, 500, 230))
    b.append(text(390, 152, "The pipeline", 18, t["text"], 700))
    at = [s["id"] for s in RUN["steps"]].index(RUN["removed"]["step"])
    for i, name in enumerate(s["label"] for s in RUN["steps"]):
        x = 390 + i * 94
        first = i == at
        b.append(
            f'<rect x="{x}" y="200" width="84" height="64" rx="10" '
            f'fill="{t["accent"] if first else t["bg"]}" stroke="{t["accent"] if first else t["line"]}" stroke-width="2"/>'
        )
        b.append(text(x + 42, 238, name, 15, t["on_accent"] if first else t["soft"], 700 if first else 400, "middle"))
    gone = next(r["name"] for r in RUN["rows_in"] if r["key"] == removed)
    where = "the first step" if at == 0 else f'the {RUN["steps"][at]["label"]} step'
    b.append(text(390, 312, f"{gone} leaves at {where}", 16, t["accent"], 700))

    # Rows on screen
    b.append(arrow(t, 878, 922, 235))
    b.append(panel(t, 930, 120, 230, 230))
    b.append(text(950, 152, "Rows on screen", 18, t["text"], 700))
    for i, name in enumerate(RUN["rows_out"]):
        b.append(text(950, 190 + i * 38, name, 17, t["soft"], family=MONO))

    # What the table tells you
    b.append(panel(t, 40, 390, 540, 96, stroke=t["warn"], fill=t["bg"]))
    b.append(text(60, 424, RUN["diagnostic"]["code"], 17, t["warn"], 700, family=MONO))
    b.append(text(60, 458, f"Two rows share id {dup}: where, what it breaks, and a key that is unique", 16, t["soft"]))
    b.append(f'<path d="M100 350 V390" stroke="{t["warn"]}" stroke-width="2.5" stroke-dasharray="5 5"/>')

    b.append(panel(t, 620, 390, 540, 96, stroke=t["accent"], fill=t["bg"]))
    b.append(text(640, 424, f"explainRow({removed})", 17, t["accent"], 700, family=MONO))
    b.append(text(640, 458, "Names the step that removed the row, and how to get it back", 16, t["soft"]))
    b.append(
        f'<path d="M432 264 V296 M432 322 V370 H660 V390" fill="none" stroke="{t["accent"]}" '
        'stroke-width="2.5" stroke-dasharray="5 5"/>'
    )

    label = (
        "How DataKable works: four rows go through the pipeline (filters, validity, search, sorting, "
        "pagination) and three come out; a diagnostic reports the duplicate key and explainRow names "
        "the step that removed the fourth"
    )
    return svg(W, H, "".join(b), label)


def main():
    files = {
        "logo.svg": logo_tile(),
        "logo-dark.svg": logo_wide("dark"),
        "logo-light.svg": logo_wide("light"),
        "how-it-works-dark.svg": how_it_works("dark"),
        "how-it-works-light.svg": how_it_works("light"),
    }
    rsvg = shutil.which("rsvg-convert")
    for name, content in files.items():
        path = OUT / name
        path.write_text(content, encoding="utf-8")
        if rsvg:
            subprocess.run([rsvg, "-z", "2", str(path), "-o", str(path.with_suffix(".png"))], check=True)
    print("wrote", ", ".join(files), "(+ PNG)" if rsvg else "(no rsvg-convert: SVG only)")


if __name__ == "__main__":
    main()
