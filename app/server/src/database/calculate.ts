// Parse only during schema planning and DDL. SQL templates contain positional
// references, never JS identifiers. String bytes use octal escapes so a literal
// cannot introduce syntax or impersonate an input slot.
import { parse } from 'acorn'
import { invalid } from '../db/errors.js'
import type { InterfaceField as Field } from './fields.js'
type Kind = 'text' | 'number' | 'date' | 'boolean' | 'null'
type Term = { sql: string; kind: Kind }
const kindOf = (f: Field): Kind =>
  f.kind === 'money' ? 'number' : ['date', 'boolean', 'number'].includes(f.kind) ? (f.kind as Kind) : 'text'
function term(sql: string, kind: Kind): Term {
  if (sql.length > 16000) return invalid('Calculation is too complex')
  return { sql: '(' + sql + ')', kind }
}
function literal(s: string) {
  if (s.includes('\0')) return invalid('A string cannot contain a zero byte')
  return term("E'" + [...Buffer.from(s)].map((n) => '\\' + n.toString(8).padStart(3, '0')).join('') + "'::text", 'text')
}
function cast(v: Term, k: Kind): string {
  if (v.kind === k || k === 'null' || v.kind === 'null') return v.sql
  if (k === 'text') return v.kind === 'date' ? 'platform.iso_day(' + v.sql + ')' : v.sql + '::text'
  if (k === 'number' && v.kind === 'boolean') return v.sql + '::int::double precision'
  if (v.kind !== 'text') return invalid('Cannot convert ' + v.kind + ' to ' + k)
  return 'platform.calc_' + k + '(' + v.sql + ')'
}
const num = (v: Term) => cast(v, 'number'),
  str = (v: Term) => cast(v, 'text'),
  bool = (v: Term) => cast(v, 'boolean')
const common = (a: Term, b: Term) =>
  a.kind === 'null' ? b.kind : b.kind === 'null' || a.kind === b.kind ? a.kind : 'text'
const unsupported = (s: string): never =>
  invalid(
    'Unsupported calculation: ' +
      s +
      '. Use const, if with return, a final return, input fields, arithmetic, comparisons, templates, Math, Date.parse and simple string or number methods.',
  )
export function translate(f: Field, fields: Field[]) {
  const { source, fields: keys } = f.computed!
  const inputs = keys.map((key) => fields.find((v) => v.key === key) ?? invalid('Unknown input ' + key))
  if (inputs.some((x) => x.multiple)) invalid('Use single values as inputs')
  let program
  try {
    program = parse(source, { ecmaVersion: 2022, allowReturnOutsideFunction: true })
  } catch {
    return unsupported('invalid syntax')
  }
  const vars = new Map<string, Term>()
  let budget = 250
  function expr(x: any): Term {
    if (!x || --budget < 0) return unsupported('missing or too many expressions')
    switch (x.type) {
      case 'Literal':
        if (x.value === null) return term('null', 'null')
        if (typeof x.value === 'string') return literal(x.value)
        if (typeof x.value === 'number' && Number.isFinite(x.value))
          return term(String(x.value) + '::double precision', 'number')
        if (typeof x.value === 'boolean') return term(String(x.value), 'boolean')
        return unsupported('literal')
      case 'Identifier':
        return vars.get(x.name) ?? unsupported(x.name)
      case 'TemplateLiteral':
        return term(
          x.quasis
            .map(
              (q: any, n: number) =>
                literal(q.value.cooked).sql + (x.expressions[n] ? ' || ' + str(expr(x.expressions[n])) : ''),
            )
            .join(' || '),
          'text',
        )
      case 'MemberExpression': {
        if (x.computed || x.optional) return unsupported('dynamic property')
        if (x.object.name === 'input') {
          const n = keys.indexOf(x.property.name)
          if (n < 0) return unsupported('undeclared input ' + x.property.name)
          return term('@' + n + '@', kindOf(inputs[n]))
        }
        if (x.property.name === 'length') return term('length(' + str(expr(x.object)) + ')', 'number')
        return unsupported(x.property.name)
      }
      case 'UnaryExpression': {
        const a = expr(x.argument)
        if (x.operator === '-') return term('-' + num(a), 'number')
        if (x.operator === '!') return term('not ' + bool(a), 'boolean')
        return unsupported(x.operator)
      }
      case 'ConditionalExpression':
        return choose(expr(x.test), expr(x.consequent), expr(x.alternate))
      case 'LogicalExpression':
      case 'BinaryExpression': {
        const a = expr(x.left),
          b = expr(x.right),
          op = x.operator,
          k = common(a, b)
        if (op === '??') return term(`coalesce(${cast(a, k)},${cast(b, k)})`, k)
        if (op === '&&' || op === '||') return term(bool(a) + (op === '&&' ? ' and ' : ' or ') + bool(b), 'boolean')
        if (['===', '!==', '<', '>', '<=', '>='].includes(op)) {
          const cmp = op === '===' ? ' is not distinct from ' : op === '!==' ? ' is distinct from ' : op
          return term(cast(a, k) + cmp + cast(b, k), 'boolean')
        }
        if (op === '+' && k === 'text') return term(str(a) + ' || ' + str(b), 'text')
        if (op === '%') return term(`mod(${num(a)}::numeric,nullif(${num(b)}::numeric,0))::double precision`, 'number')
        if (op === '/') return term(`${num(a)}::double precision/nullif(${num(b)},0)`, 'number')
        if (['+', '-', '*'].includes(op)) return term(num(a) + ' ' + op + ' ' + num(b), 'number')
        return unsupported(op)
      }
      case 'CallExpression': {
        const c = x.callee,
          args: Term[] = x.arguments.map(expr),
          [a] = args
        if (c.type === 'Identifier' && args.length === 1) {
          if (c.name === 'Number') return term(num(a), 'number')
          if (c.name === 'String') return term(str(a), 'text')
        }
        if (c.type !== 'MemberExpression' || c.computed || c.optional || x.optional)
          return unsupported(c.name ?? 'call')
        const m = c.property.name
        if (c.object.name === 'Math') {
          if (['abs', 'floor', 'ceil', 'round'].includes(m) && args.length === 1)
            return term(m + '(' + num(a) + ')', 'number')
          if (m === 'sqrt' && args.length === 1)
            return term(`case when ${num(a)}>=0 then sqrt(${num(a)}) end`, 'number')
          if (m === 'pow' && args.length === 2)
            return term('platform.calc_power(' + args.map(num).join(',') + ')', 'number')
          if (['min', 'max'].includes(m) && args.length)
            return term(
              'case when ' +
                args.map((v) => v.sql + ' is null').join(' or ') +
                ' then null else ' +
                (m === 'min' ? 'least' : 'greatest') +
                '(' +
                args.map(num).join(',') +
                ') end',
              'number',
            )
          return unsupported('Math.' + m)
        }
        if (c.object.name === 'Date' && m === 'parse' && args.length === 1)
          return term(`(${cast(a, 'date')}-date '1970-01-01')::double precision * 86400000`, 'number')
        const base = expr(c.object),
          s = str(base)
        if (m === 'toFixed' && args.length <= 1) {
          const digits = args.length ? x.arguments[0].value : 0
          if (!Number.isInteger(digits) || digits < 0 || digits > 20) return unsupported('toFixed precision')
          return term(`round(${num(base)}::numeric,${digits})::text`, 'text')
        }
        if (!args.length && ['toUpperCase', 'toLowerCase', 'trim'].includes(m))
          return term((m === 'trim' ? 'btrim' : m === 'toUpperCase' ? 'upper' : 'lower') + '(' + s + ')', 'text')
        if (args.length === 1) {
          if (m === 'includes') return term(`strpos(${s},${str(a)})>0`, 'boolean')
          if (m === 'startsWith' || m === 'endsWith')
            return term(`${m === 'startsWith' ? 'left' : 'right'}(${s},length(${str(a)}))=${str(a)}`, 'boolean')
        }
        return unsupported(m)
      }
      default:
        return unsupported(x.type)
    }
  }
  function choose(cond: Term, a: Term, b: Term) {
    const k = common(a, b)
    return term(`case when ${bool(cond)} then ${cast(a, k)} else ${cast(b, k)} end`, k)
  }
  const branches: [Term, Term][] = []
  let result: Term | undefined
  for (const x of program.body) {
    if (x.type === 'VariableDeclaration' && x.kind === 'const' && !branches.length) {
      for (const d of x.declarations) {
        if (d.id.type !== 'Identifier' || ['Math', 'Date', 'Number', 'String', 'input'].includes(d.id.name))
          return unsupported('variable name')
        vars.set(d.id.name, expr(d.init))
      }
    } else if (x.type === 'IfStatement' && !x.alternate && x.consequent.type === 'ReturnStatement')
      branches.push([expr(x.test), expr(x.consequent.argument)])
    else if (x.type === 'ReturnStatement' && x === program.body.at(-1)) result = expr(x.argument)
    else return unsupported(x.type)
  }
  if (!result) return unsupported('missing final return')
  for (const [cond, a] of branches.reverse()) result = choose(cond, a, result)
  const sql = cast(result, kindOf(f))
  return f.kind === 'money' ? 'platform.calc_money(' + sql + ')' : sql
}

export function validateCalculations(fields: Field[]) {
  function visit(f: Field, seen: Set<string>): number {
    if (seen.has(f.key)) return invalid('Calculation cycle at ' + f.key)
    if (!f.computed && !f.formula && !f.lookup) return 0
    if (seen.size >= 3) return invalid('Calculations may be at most three levels deep')
    const path = new Set([...seen, f.key])
    let lookups = f.lookup ? 1 : 0
    for (const key of f.computed?.fields ?? []) {
      lookups += visit(fields.find((v) => v.key === key) ?? invalid('Unknown input ' + key), path)
      if (lookups > 5) invalid('A calculation may use at most five lookups')
    }
    return lookups
  }
  for (const f of fields)
    if (f.computed) {
      visit(f, new Set())
      translate(f, fields)
    }
}
