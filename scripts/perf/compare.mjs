// Compares a probe between builds: fresh processes, interleaved (A B A B …), medians.
//   node scripts/perf/compare.mjs <probe.mjs> <runs> <label=dir>… -- <probe args…>
// e.g. node scripts/perf/compare.mjs scripts/perf/search-keystroke.mjs 11 \
//        v230=/tmp/pub230 head=packages/datakable -- words4-few
// The probe is run as `node [--expose-gc] <probe> <dir> <probe args…>` and prints one JSON line
// of numbers (strings and objects must be equal between the builds: reported when they differ).
// Run it on the `.nvmrc` Node, on a quiet machine.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

// Every sort goes through exsorted (the repo's rule), resolved from @datakable/core.
const { introSort } = createRequire(new URL('../../packages/core/x.js', import.meta.url))(
  'exsorted',
)

const argv = process.argv.slice(2)
const cut = argv.indexOf('--')
const [probe, runs, ...builds] = argv.slice(0, cut)
const args = argv.slice(cut + 1)
const out = {}
const fixed = {}
for (let r = 0; r < Number(runs); r++) {
  for (const build of builds) {
    const [label, dir] = build.split('=')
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
      }
    }
  }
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
