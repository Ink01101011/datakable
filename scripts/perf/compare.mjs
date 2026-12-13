// Compares a probe between builds: fresh processes, interleaved (A B A B …), medians.
//   node scripts/perf/compare.mjs <probe.mjs> <runs> <label=dir>… -- <probe args…>
// e.g. node scripts/perf/compare.mjs scripts/perf/search-keystroke.mjs 11 \
//        v230=/tmp/pub230 head=packages/datakable -- words4-few
// The probe is run as `node [--expose-gc] <probe> <dir> <probe args…>` and prints one JSON line
// of numbers (strings and objects must be equal between the builds: reported when they differ).
// Run it on the `.nvmrc` Node, on a quiet machine.
// `--out <file.jsonl>` (before `--`) also writes every reading, one line per process and number:
// { date, node, probe, args, build, process, load, metric, value } (value to 2 decimals; `load`
// the 1-minute load average when that process started). A chart is built from such a file
// (docs/eval-data/2.4.0-node22.jsonl).
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { loadavg } from 'node:os'
import { basename } from 'node:path'

// Every sort goes through exsorted (the repo's rule), resolved from @datakable/core.
const { introSort } = createRequire(new URL('../../packages/core/x.js', import.meta.url))(
  'exsorted',
)

const argv = process.argv.slice(2)
const cut = argv.indexOf('--')
const head = argv.slice(0, cut)
const at = head.indexOf('--out')
const outFile = at === -1 ? undefined : head.splice(at, 2)[1]
const [probe, runs, ...builds] = head
const args = argv.slice(cut + 1)
const out = {}
const fixed = {}
const readings = []
let processes = 0
for (let r = 0; r < Number(runs); r++) {
  for (const build of builds) {
    const [label, dir] = build.split('=')
    const load = +loadavg()[0].toFixed(2)
    processes++
    const child = spawnSync(process.execPath, ['--expose-gc', probe, dir, ...args], {
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
    })
    if (child.status !== 0) throw new Error(`${label}: ${child.stderr}`)
    const line = JSON.parse(child.stdout.trim().split('\n').at(-1))
    for (const [k, v] of Object.entries(line)) {
      const by = typeof v === 'number' ? out : fixed
      by[k] ??= {}
      if (typeof v !== 'number') by[k][label] = JSON.stringify(v)
      else {
        by[k][label] ??= []
        by[k][label].push(v)
        readings.push({ build: label, process: processes, load, metric: k, value: +v.toFixed(2) })
      }
    }
  }
}
if (outFile) {
  const date = new Date().toISOString().slice(0, 10)
  const common = { date, node: process.version, probe: basename(probe), args: args.join(' ') }
  writeFileSync(outFile, readings.map((l) => `${JSON.stringify({ ...common, ...l })}\n`).join(''))
}
const median = (xs) => {
  const s = introSort(xs.slice(), (a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
console.log(`${args.join(' ')}: ${runs} processes per build, Node ${process.version}`)
for (const [k, by] of Object.entries(out)) {
  const cells = Object.entries(by).map(
    ([label, xs]) =>
      `${label} ${median(xs).toFixed(2)} [${Math.min(...xs).toFixed(2)}-${Math.max(...xs).toFixed(2)}]`,
  )
  console.log(`  ${k.padEnd(8)} ${cells.join('   ')}`)
}
for (const [k, by] of Object.entries(fixed)) {
  const same = new Set(Object.values(by)).size === 1
  console.log(
    `  ${k.padEnd(8)} ${same ? 'equal in every build' : `DIFFERENT: ${JSON.stringify(by)}`}`,
  )
}
