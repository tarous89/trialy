// Checks of what the interface sends to the Database operations. The messages follow the
// ones the interface has always received ("limit: Too big: expected number to be <=25"),
// because a few screens show them as they are.
import { invalid } from '../db/errors.js'
import { isUuid } from '../compiler/values.js'

export type Json = Record<string, unknown>

export const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)

// Collects every problem of one input and answers with all of them, as the interface expects.
export class Problems {
  private found: string[] = []
  add(path: string, message: string): void { this.found.push(`${path}: ${message}`) }
  get any(): boolean { return this.found.length > 0 }
  throwIfAny(): void { if (this.found.length) invalid(this.found.join('; ')) }
}

const received = (value: unknown) => (value === undefined ? 'undefined' : value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)

export function uuid(value: unknown, path: string): string {
  return isUuid(value) ? value.toLowerCase() : invalid(`${path}: Invalid UUID`)
}

// A whole number within bounds; query strings arrive as text and are read as numbers.
export function integer(problems: Problems, value: unknown, path: string, min: number, max: number, fallback?: number): number {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback
    problems.add(path, `Invalid input: expected number, received ${received(value)}`)
    return min
  }
  const n = typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isInteger(n)) { problems.add(path, `Invalid input: expected number, received ${received(value)}`); return min }
  if (n < min) problems.add(path, `Too small: expected number to be >=${min}`)
  if (n > max) problems.add(path, `Too big: expected number to be <=${max}`)
  return n
}

export function text(problems: Problems, value: unknown, path: string, min: number, max: number, fallback?: string): string {
  if (value === undefined && fallback !== undefined) return fallback
  if (typeof value !== 'string') { problems.add(path, `Invalid input: expected string, received ${received(value)}`); return '' }
  if (value.length < min) problems.add(path, `Too small: expected string to have >=${min} characters`)
  if (value.length > max) problems.add(path, `Too big: expected string to have <=${max} characters`)
  return value
}

export function oneOf<T extends string>(problems: Problems, value: unknown, path: string, options: readonly T[], fallback?: T): T {
  if (value === undefined && fallback !== undefined) return fallback
  if (typeof value === 'string' && (options as readonly string[]).includes(value)) return value as T
  problems.add(path, `Invalid option: expected one of ${options.map(o => `"${o}"`).join('|')}`)
  return options[0]
}

export function list(problems: Problems, value: unknown, path: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value)) { problems.add(path, `Invalid input: expected array, received ${received(value)}`); return [] }
  if (value.length < min) problems.add(path, `Too small: expected array to have >=${min} items`)
  if (value.length > max) problems.add(path, `Too big: expected array to have <=${max} items`)
  return value
}

// Record values as the interface may send them: text, numbers, yes/no, lists of text or
// numbers, or nothing.
export function values(problems: Problems, value: unknown, path: string): Json {
  if (!isObject(value)) { problems.add(path, `Invalid input: expected record, received ${received(value)}`); return {} }
  for (const [key, v] of Object.entries(value)) {
    const scalar = (x: unknown) => (typeof x === 'string' && x.length <= 50_000) || (typeof x === 'number' && Number.isFinite(x))
    const ok = v === null || typeof v === 'boolean' || scalar(v) || (Array.isArray(v) && v.length <= 100 && v.every(scalar))
    if (!ok) problems.add(`${path}.${key}`, 'Invalid input')
  }
  return value
}

export const version = (problems: Problems, value: unknown, path = 'expectedVersion'): number => integer(problems, value, path, 0, 2_147_483_647)
