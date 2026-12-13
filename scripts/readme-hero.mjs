// Builds the README hero from measured data: `node scripts/readme-hero.mjs`.
// Reads docs/eval-data/2.3.0-node22.jsonl (written by docs/eval-data/sort-name-probe.mjs) and
// writes, into docs/assets/: hero-sort-memory.json (the spec: every number drawn, with its source),
// hero-sort-memory-dark.svg / -light.svg, and a 2x PNG of each (rendered with `rsvg-convert`).
// The font is Patrick Hand (SIL OFL 1.1, docs/assets/fonts/PatrickHand-OFL.txt), a subset made with
// fonttools: `pyftsubset PatrickHand-Regular.ttf --unicodes="U+0020-007E,U+00B7,U+00D7,U+2013,
// U+2014,U+2026,U+2190-2193,U+2248" --name-IDs='*' --no-hinting --desubroutinize`. The SVGs embed
// it as base64; rsvg-convert finds it through a temporary fontconfig file. Each PNG is then
// quantized to 256 colours by docs/assets/quantize_png.py (python3 with Pillow): about 300 KB
// instead of 830 KB, with no visible difference (#144). No npm dependencies.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('../', import.meta.url)
const DATA = 'docs/eval-data/2.3.0-node22.jsonl'
const ASSETS = 'docs/assets'
const FONT = `${ASSETS}/fonts/PatrickHand-Regular-subset.ttf`
const QUANTIZE = new URL(`${ASSETS}/quantize_png.py`, root).pathname
const OLD = '2.2.0'
const NEW = '2.3.0@9dead7a'

const lines = readFileSync(new URL(DATA, root), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
  .filter((l) => l.scenario === 'sort-name-100k')

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const stat = (build, metric) => {
  const vs = lines.filter((l) => l.build === build && l.metric === metric).map((l) => l.value)
  if (vs.length < 5) throw new Error(`${build} ${metric}: ${vs.length} readings, need 5 or more`)
  return { median: median(vs), runs: vs.length, min: Math.min(...vs), max: Math.max(...vs) }
}
const one = (key) => {
  const vs = [...new Set(lines.map((l) => l[key]))]
  if (vs.length !== 1) throw new Error(`${DATA}: expected one ${key}, found ${vs.join(', ')}`)
  return vs[0]
}

const spec = {
  source: DATA,
  date: one('date'),
  node: one('node'),
  rows: one('rows'),
  scenario: 'sort-name-100k',
  what: 'Heap a sort by name (100,000 distinct names) adds to a settled 100k-row table',
  builds: { before: OLD, after: NEW },
  keptMB: { before: stat(OLD, 'kept_mb'), after: stat(NEW, 'kept_mb') },
  firstSortMs: { before: stat(OLD, 'first_sort_ms'), after: stat(NEW, 'first_sort_ms') },
}
const runs = spec.keptMB.after.runs

const THEMES = {
  dark: {
    bg: '#0D1117',
    fg: '#E6EDF3',
    soft: '#C9D1D9',
    muted: '#8B949E',
    faint: '#6E7681',
    grey: '#6B7280',
    accent: '#4493F8',
  },
  light: {
    bg: '#FFFFFF',
    fg: '#1F2328',
    soft: '#31373D',
    muted: '#59636E',
    faint: '#6E7781',
    grey: '#818B98',
    accent: '#0969DA',
  },
}

const fmt = (n, d = 2) => n.toFixed(d)
const font = readFileSync(new URL(FONT, root)).toString('base64')

function svg(c) {
  const { before, after } = spec.keptMB
  // Bars share one scale: the 2.2.0 bar is 300 px tall.
  const base = 560
  const scale = 300 / before.median
  const hB = Math.round(before.median * scale)
  const hA = Math.round(after.median * scale)
  const fs = spec.firstSortMs
  const wB = 300
  const wA = Math.round((fs.after.median / fs.before.median) * wB)
  const ratio = Math.round((1 - after.median / before.median) * 100)
  const hand = "'Patrick Hand', 'Comic Sans MS', cursive"
  const sans = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">
  <title>DataKable 2.3.0: a sort by name over 100,000 rows keeps ${fmt(after.median)} MB, against ${fmt(before.median)} MB in 2.2.0</title>
  <defs>
    <style>@font-face { font-family: 'Patrick Hand'; src: url(data:font/ttf;base64,${font}) format('truetype'); }</style>
    <filter id="rough" x="-5%" y="-5%" width="110%" height="110%">
      <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="5" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="glow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="10" result="b"/>
      <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <pattern id="hatch" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(-40)">
      <line x1="0" y1="0" x2="0" y2="12" stroke="${c.accent}" stroke-width="4"/>
    </pattern>
    <pattern id="hatchGrey" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(-40)">
      <line x1="0" y1="0" x2="0" y2="12" stroke="${c.grey}" stroke-width="3"/>
    </pattern>
    <radialGradient id="bgGlow" cx="35%" cy="60%" r="55%">
      <stop offset="0" stop-color="${c.accent}" stop-opacity="0.10"/>
      <stop offset="1" stop-color="${c.accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <rect width="1200" height="675" fill="${c.bg}"/>
  <rect width="1200" height="675" fill="url(#bgGlow)"/>

  <g font-family="${hand}">
    <text x="60" y="78" font-size="42" fill="${c.fg}">Same 100,000 rows. Same sort by name.</text>
    <text x="60" y="130" font-size="42" fill="${c.accent}" filter="url(#glow)">DataKable 2.3 keeps half the memory.</text>

    <g filter="url(#rough)" stroke-linecap="round">
      <line x1="120" y1="${base}" x2="640" y2="${base}" stroke="${c.fg}" stroke-width="3"/>
      <line x1="120" y1="${base}" x2="120" y2="${base - 330}" stroke="${c.fg}" stroke-width="3"/>
      <rect x="185" y="${base - hB}" width="150" height="${hB}" fill="url(#hatchGrey)" stroke="${c.grey}" stroke-width="3"/>
      <rect x="415" y="${base - hA}" width="150" height="${hA}" fill="url(#hatch)" stroke="${c.accent}" stroke-width="4"/>
    </g>
    <text transform="translate(78 ${base - 165}) rotate(-90)" font-size="20" fill="${c.muted}" text-anchor="middle">heap the sort keeps</text>

    <text x="260" y="${base - hB - 16}" font-size="34" fill="${c.muted}" text-anchor="middle">${fmt(before.median)} MB</text>
    <text x="490" y="${base - hA - 18}" font-size="56" fill="${c.accent}" text-anchor="middle" filter="url(#glow)">${fmt(after.median)} MB</text>

    <text x="260" y="598" font-size="24" fill="${c.soft}" text-anchor="middle">2.2.0</text>
    <text x="490" y="598" font-size="24" fill="${c.accent}" text-anchor="middle">2.3.0</text>

    <text x="420" y="${base - hB - 64}" font-size="22" fill="${c.soft}">8 bytes a row of ranks,</text>
    <text x="420" y="${base - hB - 38}" font-size="22" fill="${c.soft}">plus an array of every name</text>
    <path d="M 415 ${base - hB - 52} C 380 ${base - hB - 60}, 355 ${base - hB - 30}, 342 ${base - hB + 18}" fill="none" stroke="${c.soft}" stroke-width="2.5" filter="url(#rough)"/>
    <path d="M 334 ${base - hB + 4} L 341 ${base - hB + 20} L 352 ${base - hB + 7}" fill="none" stroke="${c.soft}" stroke-width="2.5" stroke-linejoin="round"/>

    <text x="720" y="250" font-size="28" fill="${c.fg}">${ratio} % less, and the cost?</text>
    <text x="720" y="282" font-size="20" fill="${c.muted}">the first sort, same run (median ms)</text>

    <g filter="url(#rough)">
      <rect x="800" y="320" width="${wB}" height="34" fill="url(#hatchGrey)" stroke="${c.grey}" stroke-width="3"/>
      <rect x="800" y="400" width="${wA}" height="34" fill="url(#hatch)" stroke="${c.accent}" stroke-width="3"/>
    </g>
    <text x="720" y="345" font-size="22" fill="${c.soft}">2.2.0</text>
    <text x="720" y="425" font-size="22" fill="${c.accent}">2.3.0</text>
    <text x="800" y="380" font-size="18" fill="${c.muted}">${Math.round(fs.before.median)} ms</text>
    <text x="800" y="460" font-size="18" fill="${c.muted}">${Math.round(fs.after.median)} ms</text>

    <text x="720" y="520" font-size="22" fill="${c.soft}">The first sort takes as long as before.</text>
    <text x="720" y="550" font-size="22" fill="${c.soft}">Ranks now take 1, 2 or 4 bytes a row.</text>
  </g>

  <text x="60" y="636" font-family="${sans}" font-size="13" fill="${c.faint}">Heap a sort by name (100,000 distinct names) adds to a settled 100k-row table · datakable ${OLD} (npm) vs 2.3.0 (${NEW.split('@')[1]})</text>
  <text x="60" y="655" font-family="${sans}" font-size="13" fill="${c.faint}">Node ${spec.node.slice(1)}, production · ${runs} fresh processes per version, median · ${spec.date} · ${DATA}</text>
  <text x="1140" y="652" font-family="${sans}" font-size="22" font-weight="800" fill="${c.fg}" text-anchor="end">Data<tspan fill="${c.accent}">Kable</tspan></text>
</svg>
`
}

const out = (f) => new URL(`${ASSETS}/${f}`, root)
writeFileSync(out('hero-sort-memory.json'), `${JSON.stringify(spec, null, 2)}\n`)
const conf = mkdtempSync(join(tmpdir(), 'readme-hero-'))
try {
  const fontsConf = join(conf, 'fonts.conf')
  writeFileSync(
    fontsConf,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${new URL(`${ASSETS}/fonts`, root).pathname}</dir><include ignore_missing="yes">/etc/fonts/fonts.conf</include><include ignore_missing="yes">/opt/homebrew/etc/fonts/fonts.conf</include><cachedir>${conf}</cachedir></fontconfig>`,
  )
  for (const [name, c] of Object.entries(THEMES)) {
    const file = `hero-sort-memory-${name}`
    writeFileSync(out(`${file}.svg`), svg(c))
    const r = spawnSync(
      'rsvg-convert',
      ['-w', '2400', out(`${file}.svg`).pathname, '-o', out(`${file}.png`).pathname],
      { stdio: 'inherit', env: { ...process.env, FONTCONFIG_FILE: fontsConf } },
    )
    if (r.status !== 0) {
      console.error(`readme-hero: rsvg-convert failed for ${file}.svg (is it installed?)`)
      process.exitCode = 1
      continue
    }
    const q = spawnSync('python3', [QUANTIZE, out(`${file}.png`).pathname], { stdio: 'inherit' })
    if (q.status !== 0) {
      console.error(`readme-hero: quantizing ${file}.png failed (python3 with Pillow installed?)`)
      process.exitCode = 1
    }
  }
} finally {
  rmSync(conf, { recursive: true, force: true })
}
console.log(
  `readme-hero: ${fmt(spec.keptMB.before.median)} -> ${fmt(spec.keptMB.after.median)} MB, first sort ${spec.firstSortMs.before.median} -> ${spec.firstSortMs.after.median} ms (${runs} runs, ${spec.date})`,
)
