// The only place that puts values into SQL text (7.1 rule 2): one dollar-quoted JSON
// literal whose tag is random per request and is checked not to occur in the document.
import crypto from 'node:crypto'

export function valuesJson(args: unknown): string {
  const json = JSON.stringify(args)
  // PostgreSQL text cannot hold a zero byte; JSON.stringify escapes it as \u0000, which
  // jsonb refuses. Callers validate text before this point; this is the last guard.
  // An escaped backslash followed by u0000 is ordinary text (for example a JS regexp).
  if (json.includes('\\u0000') && json.replaceAll('\\\\', '').includes('\\u0000')) throw new Error('a value contains a zero byte')
  return json
}

export function valuesMessage(args: unknown): string {
  const json = valuesJson(args)
  let tag: string
  do { tag = '$q' + crypto.randomBytes(6).toString('hex') + '$' } while (json.includes(tag))
  // set_config returns its input. Do not send a second copy of the complete
  // request back through the driver as an unused result.
  return `select set_config('platform.args', ${tag}${json}${tag}, true) is not null`
}
