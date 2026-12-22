// Short builders for the JSON Schemas of the tools, and the check every call runs against
// its own schema. The same definition is what the host shows the model and what the server
// enforces, so a tool cannot accept an argument that it does not declare.
export const str = (description, extra = {}) => ({ type: 'string', ...(description && { description }), ...extra })
export const id = (description) => str(description, { format: 'uuid' })
export const int = (description, minimum = 0, maximum) => ({
  type: 'integer',
  minimum,
  ...(maximum && { maximum }),
  ...(description && { description }),
})
export const bool = (description) => ({ type: 'boolean', ...(description && { description }) })
export const pick = (values, description) => ({ type: 'string', enum: values, ...(description && { description }) })
export const list = (items, maxItems, description, minItems = 1) => ({
  type: 'array',
  items,
  minItems,
  ...(maxItems && { maxItems }),
  ...(description && { description }),
})
export const map = (values, description) => ({
  type: 'object',
  additionalProperties: values,
  ...(description && { description }),
})
// Properties whose name ends in "?" are optional.
export const object = (fields, description) => {
  const entries = Object.entries(fields).map(([k, v]) => [k.replace(/\?$/, ''), v])
  const required = Object.keys(fields).filter((k) => !k.endsWith('?'))
  return {
    type: 'object',
    ...(description && { description }),
    properties: Object.fromEntries(entries),
    ...(required.length && { required }),
    additionalProperties: false,
  }
}
export const oneOf = (options, description) => ({ anyOf: options, ...(description && { description }) })
// One variant of a tagged union: `kind` names it, or several that take the same fields.
export const kind = (name, fields = {}) =>
  object({ kind: Array.isArray(name) ? { type: 'string', enum: name } : { type: 'string', const: name }, ...fields })

// The schema as the host shows it. Parts that repeat are written once under $defs. Limits
// that say nothing about what to send (lengths, the pattern of an ID, the type
// beside a fixed value) are left out: every call is checked against the full schema, and a refusal
// says what to correct.
export function published(schema) {
  const short = (v, root) => {
    if (Array.isArray(v)) return v.map((x) => short(x))
    if (!v || typeof v !== 'object') return v
    return Object.fromEntries(
      Object.entries(v)
        .filter(
          ([k, x]) =>
            !(k === 'minItems' && x < 2) &&
            !['minLength', 'maxLength', 'maxItems'].includes(k) &&
            !(k === 'format' && x === 'uuid') &&
            !(k === 'minimum' && x < 2) &&
            !(k === 'additionalProperties' && !root && (x === false || !Object.keys(x).length)) &&
            !(k === 'type' && ('const' in v || Array.isArray(v.enum))),
        )
        .map(([k, x]) => [k, short(x)]),
    )
  }
  const out = short(schema, true)
  const seen = new Map()
  const walk = (v, visit) => {
    if (!v || typeof v !== 'object') return v
    for (const [k, x] of Object.entries(v)) if (x && typeof x === 'object') v[k] = visit(x) ?? walk(x, visit)
    return v
  }
  const isSchema = (v) => !Array.isArray(v) && (typeof v.type === 'string' || Array.isArray(v.anyOf) || Array.isArray(v.enum))
  const count = (v) => {
    if (!v || typeof v !== 'object') return
    if (isSchema(v)) {
      const text = JSON.stringify(v)
      seen.set(text, (seen.get(text) ?? 0) + 1)
    }
    Object.values(v).forEach(count)
  }
  count(out)
  // A reference takes about 24 characters and a definition 8 more than its text.
  const names = new Map([...seen].filter(([text, n]) => (text.length - 24) * n > text.length + 8).map(([text], n) => [text, 'd' + n]))
  const refer = (v) => {
    const name = isSchema(v) && names.get(JSON.stringify(v))
    return name ? { $ref: '#/$defs/' + name } : undefined
  }
  const defs = Object.fromEntries([...names].map(([text, name]) => [name, walk(JSON.parse(text), refer)]))
  const main = walk(out, refer)
  const used = new Set()
  const follow = (v) =>
    JSON.stringify(v).replace(/#\/\$defs\/(d\d+)/g, (_, name) => {
      if (!used.has(name)) {
        used.add(name)
        follow(defs[name])
      }
      return _
    })
  follow(main)
  const kept = Object.entries(defs).filter(([name]) => used.has(name))
  return kept.length ? { ...main, $defs: Object.fromEntries(kept) } : main
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const typed = {
  string: (v) => typeof v === 'string',
  integer: Number.isSafeInteger,
  number: Number.isFinite,
  boolean: (v) => typeof v === 'boolean',
  array: Array.isArray,
  object: isObject,
  null: (v) => v === null,
}
// Returns nothing for a valid value, or one sentence that says what to correct.
export function problem(schema, value, path = '') {
  const at = path || 'arguments'
  if (schema.anyOf) {
    const tag = isObject(value) ? value.kind : undefined
    const tags = schema.anyOf.flatMap((s) => s.properties?.kind?.const ?? s.properties?.kind?.enum ?? [])
    if (tags.length) {
      const chosen = schema.anyOf.find((s) => s.properties?.kind?.const === tag || s.properties?.kind?.enum?.includes(tag))
      return chosen ? problem(chosen, value, path) : `${at}.kind: choose one of ${tags.join(', ')}`
    }
    const found = schema.anyOf.map((s) => problem(s, value, path))
    return found.includes(undefined) ? undefined : (found.find((p) => !p.startsWith(at + ':')) ?? found[0])
  }
  if (schema.const !== undefined && value !== schema.const) return `${at}: expected ${JSON.stringify(schema.const)}`
  if (schema.type && !typed[schema.type](value)) return `${at}: expected ${schema.type === 'integer' ? 'a whole number' : schema.type}`
  if (schema.enum && !schema.enum.includes(value)) return `${at}: choose one of ${schema.enum.join(', ')}`
  if (schema.format === 'uuid' && !UUID.test(value)) return `${at}: expected an ID returned by a TrialAgents tool`
  if (typeof value === 'string' && value.length < (schema.minLength ?? 0)) return `${at}: is empty`
  if (typeof value === 'string' && value.length > (schema.maxLength ?? Infinity)) return `${at}: use up to ${schema.maxLength} characters`
  if (typeof value === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)))
    return `${at}: out of range`
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) return `${at}: is empty`
    if (value.length > (schema.maxItems ?? Infinity)) return `${at}: use up to ${schema.maxItems} items`
    for (const [n, v] of value.entries()) {
      const p = schema.items && problem(schema.items, v, `${at}[${n}]`)
      if (p) return p
    }
  }
  if (isObject(value) && (schema.properties || schema.additionalProperties !== undefined)) {
    const known = schema.properties ?? {},
      name = (k) => (path ? path + '.' : '') + k
    for (const k of schema.required ?? []) if (value[k] === undefined) return `${name(k)}: is required`
    for (const [k, v] of Object.entries(value)) {
      const own = Object.hasOwn(known, k) ? known[k] : schema.additionalProperties
      if (own === false) return `${name(k)}: unknown argument`
      const p = isObject(own) && v !== undefined && problem(own, v, name(k))
      if (p) return p
    }
  }
}
