// Input checks of the Home operations. The messages are the ones the interface has always
// received for these mistakes (recorded fixtures), so a notice reads as before.
import { invalid } from '../db/errors.js'

type Input = Record<string, unknown>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

// Refuses a key the operation does not know: a misspelt argument must not be ignored.
// `workspaceId` travels beside the input and is tolerated inside it.
export function known(input: Input, keys: string[]): void {
  const extra = Object.keys(input).find(key => key !== 'workspaceId' && !keys.includes(key))
  if (extra) invalid(`: Unrecognized key: "${extra}"`)
}

export const uuid = (value: unknown, field: string): string => (isUuid(value) ? value : invalid(`${field}: Invalid UUID`))

export function oneOf<T extends string>(value: unknown, field: string, options: readonly T[], fallback?: T): T {
  if (value === undefined && fallback !== undefined) return fallback
  return options.includes(value as T) ? (value as T) : invalid(`${field}: Invalid option: expected one of ${options.map(o => `"${o}"`).join('|')}`)
}

// A whole number in a range. Query strings deliver numbers as text (GET /api/account/home).
export function integer(value: unknown, field: string, min: number, max: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isInteger(n)) return invalid(`${field}: Invalid input: expected number`)
  if (n < min) invalid(`${field}: Too small: expected number to be >=${min}`)
  if (n > max) invalid(`${field}: Too big: expected number to be <=${max}`)
  return n
}

export function text(value: unknown, field: string, max: number, fallback = ''): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string') return invalid(`${field}: Invalid input: expected string`)
  if (value.length > max) invalid(`${field}: Too big: expected string to have <=${max} characters`)
  return value
}

// A switch that a query string delivers as 'true' or 'false'.
export function flag(value: unknown, field: string): boolean {
  if (value === undefined) return false
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return invalid(`${field}: Invalid input: expected boolean`)
}

export const confirmed = (value: unknown): void => { if (value !== true) invalid('confirmed: Invalid input: expected true') }

// SQL fragments every module of this area shares.
export const ISO = (column: string): string => `to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
export const W = "(platform.args()->>'workspace')::uuid"

// The caller's role on app `a` inside a workspace request (9.1 rules 2 and 3): an
// organization owner owns every app; otherwise the person's own row, else the team
// default. Archived apps are not in the access snapshot, so the archive works this out
// in the statement, by the same rule. Needs the CTE ME in the statement.
export const ME = "me as materialized (select platform.request_workspace()->>'orgRole' as org_role, platform.args()->>'user' as id)"
export const APP_ROLE = `(case when (select org_role from me) = 'owner' then 'owner' else coalesce(
  (select am.role from platform.app_members am where am.workspace_id = a.workspace_id and am.app_id = a.id and am.user_id = (select id from me)),
  nullif(a.team_default_role, 'none')) end)`
