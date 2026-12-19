// The recorded behaviour of the current server (TECHNICAL_SCOPE.md 14.3 item 1): request
// and response pairs in tests/fixtures/platform/recorded. The new router must answer the
// same request with the same status, the same keys and the same value types; ids, times
// and other values are compared by shape.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

export type Recorded = { case: string; op: string; actor: string; method: string; path: string; input: any; status: number; response: any }
const directory = path.resolve(import.meta.dirname, '../fixtures/platform/recorded')
const areas = new Map<string, Recorded[]>()

export function recorded(area: string): Recorded[] {
  if (!areas.has(area)) areas.set(area, JSON.parse(fs.readFileSync(path.join(directory, area + '.json'), 'utf8')))
  return areas.get(area)!
}
export function fixture(area: string, name: string): Recorded {
  const found = recorded(area).find(entry => entry.case === name)
  if (!found) throw new Error(`no recorded case "${name}" in ${area}`)
  return found
}

const kind = (value: unknown): string => (value === null || value === undefined ? 'null' : Array.isArray(value) ? 'array' : typeof value)

// The differences in shape between an answer and the recorded one. A null on either side
// matches anything (the field is nullable); an array is compared element by element with
// the first recorded element; `ignore` names paths that differ by a recorded decision.
export function shapeDifferences(actual: unknown, expected: unknown, ignore: (string | RegExp)[] = [], at = ''): string[] {
  if (ignore.some(rule => (typeof rule === 'string' ? rule === at : rule.test(at)))) return []
  const a = kind(actual), e = kind(expected)
  if (a === 'null' || e === 'null') return []
  if (a !== e) return [`${at || '(root)'}: ${a} instead of ${e}`]
  if (a === 'array') {
    const model = (expected as unknown[])[0]
    return model === undefined ? [] : (actual as unknown[]).slice(0, 5).flatMap((item, index) => shapeDifferences(item, model, ignore, `${at}[${index}]`).map(d => d.replace(`[${index}]`, '[]')))
      .filter((difference, index, all) => all.indexOf(difference) === index)
  }
  if (a !== 'object') return []
  const got = actual as Record<string, unknown>, want = expected as Record<string, unknown>
  const out: string[] = []
  for (const key of Object.keys(want)) {
    const where = at ? `${at}.${key}` : key
    if (ignore.some(rule => (typeof rule === 'string' ? rule === where : rule.test(where)))) continue
    if (!(key in got)) out.push(`${where}: missing`)
    else out.push(...shapeDifferences(got[key], want[key], ignore, where))
  }
  for (const key of Object.keys(got)) {
    const where = at ? `${at}.${key}` : key
    if (!(key in want) && !ignore.some(rule => (typeof rule === 'string' ? rule === where : rule.test(where)))) out.push(`${where}: not in the recording`)
  }
  return out
}

// Asserts status, error code and shape against one recorded case.
export function assertRecorded(area: string, name: string, answer: { status: number; body: unknown }, options: { ignore?: (string | RegExp)[]; status?: number } = {}): void {
  const want = fixture(area, name)
  assert.equal(answer.status, options.status ?? want.status, `${area} / ${name}: status (${JSON.stringify(answer.body).slice(0, 300)})`)
  if (want.status >= 400) {
    assert.equal((answer.body as { error?: string }).error, want.response.error, `${area} / ${name}: error code`)
    return
  }
  assert.deepEqual(shapeDifferences(answer.body, want.response, options.ignore), [], `${area} / ${name}: shape`)
}
