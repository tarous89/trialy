// Retry keys (7.3) for operations other than a record save. The first call with a key does
// the work and stores ids; a repeated call answers with those ids and does nothing.
import crypto from 'node:crypto'
import { fail, invalid, PlatformError, STATE, stateOf } from '../db/errors.js'
import type { Session } from '../access/snapshot.js'
import type { Context } from '../router/types.js'
import { runInWorkspace } from './context.js'

export type RetryKey = { scope: string; key: string; digest: string }
type Json = Record<string, any>

export const CLAIM_KEY = 'select to_json(platform.claim_request_key()) as r'
const ROW = `workspace_id = (platform.args()->>'workspace')::uuid and user_id = coalesce(platform.args()->>'user', '')
  and scope = platform.args() #>> '{requestKey,scope}' and key = platform.args() #>> '{requestKey,key}'`
export const STORE_KEY = (result: string) => `with k as (update platform.request_keys set result = ${result} where ${ROW} returning 1) select to_json(count(*)) as r from k`

export function retryKey(session: Session, action: string, key: unknown, input: unknown): RetryKey | undefined {
  if (key === undefined) return undefined
  if (typeof key !== 'string' || !key.trim() || key.length > 128) return invalid('requestKey: expected 1 to 128 characters')
  const digest = crypto.createHash('sha256').update(JSON.stringify([session.userId, action, input])).digest('hex')
  return { scope: `${session.principal}:${session.appId ?? ''}:${action}`, key, digest }
}
export const keyReused = (): never => fail(409, 'key_reused', 'This request key was used for a different change')

export async function keyed<T>(context: Context, key: RetryKey | undefined, answer: (stored: Json) => T, run: () => Promise<T>): Promise<T | (T & { replayed: true })> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof PlatformError || !key) throw error
    if (stateOf(error) === STATE.keyReused) return keyReused()
    if (stateOf(error) !== STATE.replay) throw error
    return runInWorkspace(context.db, context.session, context.workspaceId, {}, () => ({
      args: { requestKey: key },
      statements: [`select coalesce(result, '{}'::jsonb) as r from platform.request_keys where ${ROW}`],
      read: ([stored]) => ({ ...answer(stored as Json), replayed: true as const }),
    }))
  }
}
