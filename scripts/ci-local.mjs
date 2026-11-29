// The local gate: every check GitHub CI ran (`.github/workflows/ci.yml`, now started by hand only),
// run on this machine, in order, with each exit code. Usage: `pnpm ci:local [--no-floor]`.
// - Refuses to run on a Node other than the major in `.nvmrc` (memory and timing budgets differ
//   between V8 versions: a gate on another Node proves nothing about the CI Node).
// - The engines-floor smoke test packs the packages and loads the tarballs on Node 18
//   (`engines.node` >=18.18): set DATAKABLE_FLOOR_NODE to that Node's binary, or have mise install
//   `node@18`. `--no-floor` skips it and says so. It needs the npm registry (React).
// - Not covered here: Windows (CI ran the same checks on windows-latest, except budgets).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const win = process.platform === 'win32'
const noFloor = process.argv.includes('--no-floor')
const want = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8')
  .trim()
  .replace(/^v/, '')
const have = process.versions.node
if (have.split('.')[0] !== want.split('.')[0]) {
  console.error(`ci:local: Node ${have}, but .nvmrc pins ${want}. Run it on Node ${want}.`)
  process.exit(2)
}

const results = []
function step(name, cmd, args, opts = {}) {
  console.log(`\n▶ ${name}`)
  const t = Date.now()
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: win, ...opts })
  const code = r.status ?? 1
  results.push({ name, code, s: ((Date.now() - t) / 1000).toFixed(1) })
  return code
}

for (const s of [
  'lint',
  'build',
  'typecheck',
  'test',
  'check:pkg',
  'check:catalog',
  'check:budgets',
  'audit',
]) {
  if (s === 'lint') step('install --frozen-lockfile', 'pnpm', ['install', '--frozen-lockfile'])
  step(s, 'pnpm', [s])
}

function floorNode() {
  if (process.env.DATAKABLE_FLOOR_NODE) return process.env.DATAKABLE_FLOOR_NODE
  const r = spawnSync('mise', ['where', 'node@18'], { encoding: 'utf8', shell: win })
  if (r.status !== 0) return null
  const bin = join(r.stdout.trim(), 'bin', win ? 'node.exe' : 'node')
  return existsSync(bin) ? bin : null
}

if (noFloor) {
  results.push({ name: 'engines floor (Node 18)', code: 'skipped (--no-floor)', s: '-' })
} else {
  const node18 = floorNode()
  if (!node18) {
    console.error(
      '\nci:local: no Node 18 found (set DATAKABLE_FLOOR_NODE or `mise install node@18`).',
    )
    results.push({ name: 'engines floor (Node 18)', code: 'no Node 18', s: '-' })
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'datakable-tarballs-'))
    try {
      const packed = step('pack', 'pnpm', [
        '-r',
        '--filter',
        './packages/*',
        'pack',
        '--pack-destination',
        dir,
      ])
      if (packed === 0) {
        const v = spawnSync(node18, ['-v'], { encoding: 'utf8' }).stdout.trim()
        step(`engines floor (Node ${v})`, node18, ['scripts/smoke-packed.mjs', dir], {
          shell: false,
        })
      } else {
        results.push({ name: 'engines floor (Node 18)', code: 'not run (pack failed)', s: '-' })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

console.log(`\nci:local on Node ${have} (${process.platform})`)
for (const r of results) console.log(`  ${String(r.code).padEnd(22)} ${r.name} (${r.s} s)`)
process.exit(results.every((r) => r.code === 0 || String(r.code).startsWith('skipped')) ? 0 : 1)
