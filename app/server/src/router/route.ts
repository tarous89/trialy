// Dispatch of one operation. The error shape is the interface's contract (Appendix A §1
// item 4): {error: <code>, message, details?}, with the HTTP status beside it.
import crypto from 'node:crypto'
import { claimApproval } from '../previews/tokens.js'
import { fail, PlatformError, translate } from '../db/errors.js'
import { refuseForPlan } from '../account/plans.js'
import type { Caller, Operation, Platform, Request, Response } from './types.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const registry = new Map<string, Operation>()
const ANONYMOUS: Caller = { userId: '', email: '', firstName: '', lastName: '', principal: 'person', channel: 'website' }

export function define(operations: Record<string, Operation>): void {
  for (const [name, operation] of Object.entries(operations)) {
    if (registry.has(name)) throw new Error(`operation ${name} is defined twice`)
    registry.set(name, operation)
  }
}
export const operationNames = (): string[] => [...registry.keys()].sort()
export const operation = (name: string): Operation | undefined => registry.get(name)

export function errorResponse(error: unknown): Response {
  let known = translate(error)
  if (!(known instanceof PlatformError)) {
    try { refuseForPlan(error) } catch (mapped) { known = mapped }
  }
  if (known instanceof PlatformError) {
    return { status: known.status, body: { error: known.code, message: known.message, ...(known.details ? { details: known.details } : {}) } }
  }
  // Nothing of an unexpected error reaches the caller; the host logs it with the request id.
  return { status: 500, body: { error: 'unavailable', message: 'TrialAgents could not complete the request. Try again.' } }
}

export async function route(platform: Platform, caller: Caller | null, request: Request, onError?: (error: unknown, requestId: string) => void): Promise<Response> {
  const requestId = typeof request.requestId === 'string' && UUID.test(request.requestId) ? request.requestId : crypto.randomUUID()
  try {
    const found = typeof request.op === 'string' ? registry.get(request.op) : undefined
    if (!found) return fail(404, 'not_found', 'Unknown operation')
    if (!caller && !found.public) return fail(401, 'unauthenticated', 'Sign in to TrialAgents')
    caller ??= ANONYMOUS
    if (found.website && caller.channel !== 'website') return fail(403, 'forbidden', 'This is done on the website')
    if (found.write && caller.channel === 'website' && (!caller.csrf || request.csrf !== caller.csrf)) return fail(403, 'csrf', 'Refresh and retry')
    const input = request.input ?? {}
    if (typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_input', 'The input must be an object')
    let workspaceId = ''
    if (found.scope === 'workspace' || (request.op === 'commit_change' && caller.channel.startsWith('panel-'))) {
      workspaceId = String(request.workspace ?? '')
      if (!UUID.test(workspaceId)) return fail(404, 'not_found', 'Workspace not found')
    }
    const session = { userId: caller.userId, principal: caller.principal, requestId }
    const context = { platform, db: platform.db, caller, session, workspaceId, requestId }
    const approval = request.approvalToken === undefined ? undefined : await claimApproval(context, request.op, input, request.approvalToken)
    const body = await found.run({ ...context, approval }, input as Record<string, any>)
    return { status: found.status ?? 200, body: body === undefined ? null : body }
  } catch (error) {
    const response = errorResponse(error)
    if (response.status >= 500) onError?.(error, requestId)
    return response
  }
}
