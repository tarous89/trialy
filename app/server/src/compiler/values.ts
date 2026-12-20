// How compiled statements read their values (7.1 rule 2). Every statement starts with one
// materialised expression that parses the request's JSON once; a value is then read by
// key through a scalar sub-select, which the planner evaluates once per statement and can
// use as an index key (measured in phase 0: the same plans as with typed literals).
export const ARGS = "a as materialized (select current_setting('platform.args')::jsonb as j)"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// Identifiers and integers the compiler takes from the catalog or has validated itself.
// These are the only literals a work message contains; none is a record value.
export function uuidLiteral(id: string): string {
  if (!UUID.test(id)) throw new Error('not a uuid')
  return `'${id.toLowerCase()}'::uuid`
}
export function intLiteral(n: number): string {
  if (!Number.isInteger(n)) throw new Error('not an integer')
  return String(n)
}
export function keyLiteral(key: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) throw new Error('not a key')
  return `'${key}'`
}
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

// Collects the values of one statement under a path of the request's arguments and hands
// out the expression that reads each one.
export class Values {
  readonly doc: Record<string, unknown> = {}
  private n = 0
  constructor(private path: (string | number)[]) {}

  private at(key: string): string { return [...this.path, key].join(',') }

  // A scalar: (select (j #>> '{q,0,v1}')::type from a)
  scalar(value: unknown, type: string): string {
    const key = `v${this.n++}`
    this.doc[key] = value
    return `(select (j #>> '{${this.at(key)}}')::${type} from a)`
  }

  // A list as an array of the given element type.
  array(values: unknown[], type: string): string {
    const key = `v${this.n++}`
    this.doc[key] = values
    // the outer cast keeps "= any(...)" reading this as an array and not as a set of rows
    return `((select array(select jsonb_array_elements_text(j #> '{${this.at(key)}}')) from a)::${type}[])`
  }

  // A JSON document, for a save's changes.
  json(value: unknown): string {
    const key = `v${this.n++}`
    this.doc[key] = value
    return `(select j #> '{${this.at(key)}}' from a)`
  }
}

// Reads a top-level argument of the request (the acting user, the workspace).
export const requestArg = (name: 'user' | 'workspace' | 'principal' | 'app' | 'request'): string => `(select j ->> '${name}' from a)`
