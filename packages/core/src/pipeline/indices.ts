const all = new WeakMap<readonly unknown[], WeakRef<Uint32Array>>()

/**
 * `[0, 1, …, n - 1]` for `data`: the input of the first pipeline step. Held weakly (#135: 4 bytes
 * per row, 0.38 MB at 100k rows): the same array for as long as a step, a memo or a row model
 * holds it (of any table of `data`), so its identity still keys what they keep; built again
 * (n writes) when nothing does and it is asked for, which is when the first step has to run.
 */
export function allRows(data: readonly unknown[]): Uint32Array {
  let out = all.get(data)?.deref()
  if (out) return out
  const n = data.length
  out = new Uint32Array(n)
  for (let i = 0; i < n; i++) out[i] = i
  all.set(data, new WeakRef(out))
  return out
}
