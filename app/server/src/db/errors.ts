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
