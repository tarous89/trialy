// Errors of the Platform server. PlatformError is what an operation answers with; the
// codes are the ones the interface already knows (Appendix A §5c) plus the new ones the
// scope names (plan_limit, busy, capability_unavailable).
export class PlatformError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) {
    super(message)
  }
}

export const fail = (status: number, code: string, message: string, details?: Record<string, unknown>): never => {
  throw new PlatformError(status, code, message, details)
}

export const notFound = (what = 'Not found'): never => fail(404, 'not_found', what)
export const invalid = (message: string, details?: Record<string, unknown>): never => fail(400, 'invalid_input', message, details)
export const forbidden = (message = 'You do not have access to this'): never => fail(403, 'forbidden', message)

// SQLSTATE values raised by the request functions of schema.sql (7.1, 7.3, 8.2).
export const STATE = {
  stale: 'PV001', archived: 'PV002', rows: 'PV003', schemaChange: 'PV004', replay: 'PV005', keyReused: 'PV006',
  noWorkspace: 'PV013', deadline: 'PV008', unique: 'PV009', noActor: 'PV010', frozen: 'PV011', person: 'PV012', planLimit: 'PV007', ownerNeeded: 'PV014', guard: 'PV015',
} as const

// Errors that mean the cached catalog no longer matches the database (7.1).
export const STALE_CATALOG_STATES = new Set(['42P01', '42703', '42804'])

export type DatabaseError = Error & { code?: string; constraint_name?: string; column_name?: string }
export const stateOf = (error: unknown): string | undefined =>
  error && typeof error === 'object' && 'code' in error && typeof (error as DatabaseError).code === 'string' ? (error as DatabaseError).code : undefined

// What a guard inside a statement (platform.require, PV015) answers: the message of the
// database error is the code; this table gives its status and its sentence.
const GUARDS: Record<string, [number, string]> = {
  forbidden: [403, 'You do not have access to this'],
  not_found: [404, 'Not found'],
  draft_preview: [403, 'This is a preview. Publish the app to save changes.'],
  native_disabled: [403, 'Native apps are disabled for this workspace.'],
  owner_required: [403, 'Only an organization owner can do this'],
  app_owner_required: [403, 'Only an owner of the app can do this'],
  human_required: [403, 'Only a signed-in person can do this'],
  stale_version: [409, 'This changed since you opened it. Refresh and try again.'],
  workspace_archived: [409, 'This workspace is archived and cannot be changed.'],
  conflict: [409, 'This conflicts with a change made elsewhere. Refresh and try again.'],
}

// Database refusals that mean the same for every operation. Anything else is returned
// unchanged and ends as `unavailable` in the router.
export function translate(error: unknown): unknown {
  if (error instanceof PlatformError) return error
  const state = stateOf(error)
  const message = (error as Error | undefined)?.message ?? ''
  if (state === STATE.guard) {
    const [status, sentence] = GUARDS[message] ?? [message.endsWith('_required') ? 403 : 409, 'This is not possible at the moment']
    return new PlatformError(status, message, sentence)
  }
  if (state === STATE.ownerNeeded) return new PlatformError(409, 'last_owner', 'An organization needs at least one owner. Make someone else an owner first.')
  if (state === STATE.noWorkspace) return new PlatformError(404, 'not_found', 'Workspace not found')
  if (state === STATE.archived) return new PlatformError(409, 'workspace_archived', 'This workspace is archived and cannot be changed.')
  if (state === STATE.schemaChange) return new PlatformError(503, 'busy', 'The workspace is being updated. Try again in a moment.', { retryable: true })
  if (state === STATE.deadline || state === '57014' || state === '55P03') return new PlatformError(503, 'busy', 'The request took too long. Try again.', { retryable: true })
  if (state === '22P02') return new PlatformError(400, 'invalid_input', 'An id in the request is not valid')
  return error
}
