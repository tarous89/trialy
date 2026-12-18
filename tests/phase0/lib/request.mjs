// The three ways of sending one request that phase 0 compares (TECHNICAL_SCOPE.md 7.1).
//
//   C  split:   begin | values message | work message | commit, written in one flight
//   B  call:    one function call with the values as one bound parameter
//   D  begin:   a conventional transaction with bound parameters (sql.begin)
//
// A request is {args, statements}. args is the JSON document of values. A statement is
// {text} for forms C and B, where the text reads its values from the transaction setting,
// and {bound: {text, values}} for form D, where the same statement uses $n parameters.
// Every data statement returns one row with one json column named r.
import crypto from 'node:crypto'

// The only place that puts values into SQL text: one dollar-quoted JSON literal whose tag
// is random per request and does not occur in the document.
export function valuesMessage(args) {
  const json = JSON.stringify(args)
  let tag
  do { tag = '$q' + crypto.randomBytes(6).toString('hex') + '$' } while (json.includes(tag))
  return `select set_config('platform.args', ${tag}${json}${tag}, true)`
}

export const workMessage = statements =>
  ['select platform.begin_request() as rev', ...statements.flatMap(s => ['select platform.tick()', s.text])].join(';\n')

// A control-plane read: platform tables only, no workspace schema, no role switch (9.5).
// control = {args, text, bound: {text, values}}; the statement returns one json column r.
export async function sendControl(sql, form, control, timing) {
  const started = performance.now()
  try {
    if (form !== 'C') return (await sql.unsafe(control.bound.text, control.bound.values))[0]?.r
    const connection = await sql.reserve()
    try {
      const settled = await Promise.allSettled([
        connection.unsafe('begin read only'), connection.unsafe(valuesMessage(control.args)), connection.unsafe(control.text), connection.unsafe('commit')])
      const error = rejected(settled)
      if (error) throw error
      return settled[2].value[0]?.r
    } finally { connection.release() }
  } finally { if (timing) timing.held = performance.now() - started }
}

function rejected(settled) {
  const failed = settled.find(s => s.status === 'rejected')
  return failed ? failed.reason : null
}

export async function sendSplit(sql, { args, statements }, timing) {
  const connection = await sql.reserve()
  const held = performance.now()
  try {
    const settled = await Promise.allSettled([
      connection.unsafe('begin'),
      connection.unsafe(valuesMessage(args)),
      connection.unsafe(workMessage(statements)),
      connection.unsafe('commit'),
    ])
    const error = rejected(settled)
    if (error) throw error
    const results = settled[2].value
    return { rev: results[0][0].rev, results: results.filter((_, i) => i > 0 && i % 2 === 0).map(r => r[0]?.r) }
  } finally {
    if (timing) timing.held = performance.now() - held
    connection.release()
  }
}

export async function sendCall(sql, { args, statements }, timing) {
  const connection = await sql.reserve()
  const held = performance.now()
  try {
    const rows = await connection.unsafe('select platform.run_request($1::text::jsonb, $2::text[]) as r', [JSON.stringify(args), statements.map(s => s.text)])
    const out = rows.map(row => row.r)
    return { rev: out[0], results: out.slice(1) }
  } finally {
    if (timing) timing.held = performance.now() - held
    connection.release()
  }
}

export async function sendBegin(sql, { args, statements }, timing) {
  const started = performance.now()
  try {
    return await sql.begin(async t => {
      await t.unsafe("select set_config('platform.args', $1, true)", [JSON.stringify(args)])
      const [{ rev }] = await t.unsafe('select platform.begin_request() as rev')
      const results = []
      for (const statement of statements) {
        await t.unsafe('select platform.tick()')
        const rows = statement.bound
          ? await t.unsafe(statement.bound.text, statement.bound.values)
          : await t.unsafe(statement.text)
        results.push(rows[0]?.r)
      }
      return { rev, results }
    })
  } finally {
    // sql.begin takes its connection from the pool itself; the time held is the whole call.
    if (timing) timing.held = performance.now() - started
  }
}

export const FORMS = { C: sendSplit, B: sendCall, D: sendBegin }
