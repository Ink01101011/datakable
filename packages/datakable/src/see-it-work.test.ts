// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { READMES, readRepo } from './docs-files'

/**
 * See it work (#144): the transcript in the four READMEs is the output of
 * `docs/examples/see-it-work.mjs`, and the how-it-works diagram (`docs/assets/how-it-works.json`,
 * drawn by `docs/assets/build_images.py`) shows that same run. The script runs here against the
 * source, in development (diagnostics print in full), through a real `Console` whose stdout and
 * stderr are one stream, as a terminal shows them. A change of a diagnostic's wording, of the
 * explain report or of the script fails here instead of leaving the READMEs stale.
 */

// No @types/node here: declare just what is used.
type Sink = { write(chunk: unknown, encoding?: unknown, done?: () => void): boolean }
const { Console } = (await import('node:console' as string)) as {
  Console: new (streams: { stdout: Sink; stderr: Sink }) => Console
}
const { Writable } = (await import('node:stream' as string)) as {
  Writable: new (options: {
    write(chunk: unknown, encoding: unknown, done: () => void): void
  }) => Sink
}

const SCRIPT = 'docs/examples/see-it-work.mjs'

async function run(): Promise<string> {
  let text = ''
  const stream = new Writable({
    write(chunk, _encoding, done) {
      text += String(chunk)
      done()
    },
  })
  vi.stubGlobal('console', new Console({ stdout: stream, stderr: stream }))
  try {
    await import('../../../docs/examples/see-it-work.mjs' as string) // SCRIPT
  } finally {
    vi.unstubAllGlobals()
  }
  return text.trimEnd()
}

/** The first ```text block under a README's "## See it work". */
function transcript(readme: string): string | undefined {
  const text = readRepo(readme)
  const at = text.indexOf('## See it work')
  if (at === -1) return undefined
  const block = /^```text\n([\s\S]*?)^```$/m.exec(text.slice(at))
  return block?.[1]?.trimEnd()
}

type Diagram = {
  rows_in: { key: string; name: string; city: string }[]
  steps: { id: string; label: string }[]
  removed: { key: string; step: string }
  rows_out: string[]
  diagnostic: { code: string; key: string }
}

const output = await run()

describe('See it work (#144)', () => {
  it('the script prints the diagnostic, the rows and the explain report', () => {
    expect(output).toContain('DK_DUPLICATE_ROW_KEY')
    expect(output).toContain('← removed here')
  })

  it.each(READMES)('%s shows the output of a run, byte for byte', (readme) => {
    expect(transcript(readme)).toBe(output)
  })

  describe('the how-it-works diagram shows the same run', () => {
    const diagram = JSON.parse(readRepo('docs/assets/how-it-works.json')) as Diagram
    const script = readRepo(SCRIPT)
    const lines = output.split('\n')

    it('the rows that go in are the rows of the script', () => {
      const users = [
        ...script.matchAll(/\{ id: (\d+), name: '([^']+)', age: \d+, city: '([^']+)' \}/g),
      ].map(([, key, name, city]) => ({ key, name, city }))
      expect(users).toHaveLength(4)
      expect(diagram.rows_in).toEqual(users)
    })

    it('the rows that come out, in order', () => {
      const printed = lines.find((l) => l.startsWith('[ '))
      expect(printed).toBe(`[ ${diagram.rows_out.map((n) => `'${n}'`).join(', ')} ]`)
    })

    it('the removed row, the step that removed it, and the steps in pipeline order', () => {
      expect(script).toContain(`explainRow(${diagram.removed.key})`)
      expect(lines.some((l) => l.startsWith(`row ${diagram.removed.key} ·`))).toBe(true)
      const steps = lines.filter((l) => /^ {2}[✗·✓] /.test(l)).map((l) => l.trim().split(/\s+/)[1])
      expect(diagram.steps.map((s) => s.id)).toEqual(steps)
      const removedAt = lines.find((l) => l.includes('← removed here'))
      expect(removedAt?.trim().split(/\s+/)[1]).toBe(diagram.removed.step)
    })

    it('the diagnostic and the key it reports', () => {
      expect(lines[0]).toContain(`${diagram.diagnostic.code}:`)
      expect(lines[0]).toContain(`share id = ${diagram.diagnostic.key}`)
    })

    it('the images were drawn from this data', () => {
      for (const theme of ['dark', 'light']) {
        const svg = readRepo(`docs/assets/how-it-works-${theme}.svg`)
        for (const row of diagram.rows_in) expect(svg).toContain(`>${row.name}<`)
        for (const step of diagram.steps) expect(svg).toContain(`>${step.label}<`)
        expect(svg).toContain(`>${diagram.diagnostic.code}<`)
        expect(svg).toContain(`>explainRow(${diagram.removed.key})<`)
      }
    })
  })
})
