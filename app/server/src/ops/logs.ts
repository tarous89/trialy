// Logs (Appendix A "Logs", Appendix C §D.7): the workspace's activity with its filters,
// the before and after of one event, and one app's own log. All three only read. The CSV
// export of the Logs screen is made in the browser from pages of read_workspace_activity,
// and the screen's App and Project filters are filled from the `apps` and `projects` of
// the same answer, so there is no operation for either.
import { invalid, notFound } from '../db/errors.js'
import { define } from '../router/route.js'
import { isUuid } from '../compiler/values.js'
import { isTime, readBefore } from '../logs/cursor.js'
import { CATEGORIES, OUTCOMES } from '../logs/present.js'
import { activityChanges, activityPage, appLog, type ActivityQuery } from '../logs/read.js'

type Input = Record<string, unknown>

// The messages are those the interface has always shown for these inputs.
function whole(input: Input, key: string, min: number, max: number, fallback: number): number {
  const value = input[key] ?? fallback
  if (typeof value !== 'number' || !Number.isInteger(value)) return invalid(`${key}: Invalid input: expected number`)
  if (value < min) return invalid(`${key}: Too small: expected number to be >=${min}`)
  if (value > max) return invalid(`${key}: Too big: expected number to be <=${max}`)
  return value
}
function oneOf<T extends string>(input: Input, key: string, options: readonly T[]): T {
  const value = input[key] ?? options[0]
  return options.includes(value as T) ? value as T : invalid(`${key}: Invalid option: expected one of ${options.map(o => `"${o}"`).join('|')}`)
}
function uuid(input: Input, key: string): string | undefined {
  const value = input[key]
  return value === undefined ? undefined : isUuid(value) ? value : invalid(`${key}: Invalid UUID`)
}
function time(input: Input, key: string): string | undefined {
  const value = input[key]
  return value === undefined ? undefined : isTime(value) ? value : invalid(`${key}: Invalid ISO datetime`)
}

function activityQuery(input: Input): ActivityQuery {
  const query = input.query ?? ''
  if (typeof query !== 'string') invalid('query: Invalid input: expected string')
  if ((query as string).length > 200) invalid('query: Too big: expected string to have <=200 characters')
  // A person's id is the shared account's id, which is text; the other ids are the Platform's own.
  const actorId = input.actorId
  if (actorId !== undefined && (typeof actorId !== 'string' || !actorId || actorId.length > 200)) invalid('actorId: Invalid input: expected string')
  const before = readBefore(input.before)
  if (!before) invalid('before: Invalid ISO datetime')
  return {
    offset: whole(input, 'offset', 0, Number.MAX_SAFE_INTEGER, 0), limit: whole(input, 'limit', 1, 200, 25), query: (query as string).trim(),
    category: oneOf(input, 'category', CATEGORIES), outcome: oneOf(input, 'outcome', OUTCOMES),
    actorId: actorId as string | undefined, projectId: uuid(input, 'projectId'), appId: uuid(input, 'appId'), resourceId: uuid(input, 'resourceId'),
    since: time(input, 'since'), until: time(input, 'until'), before: before!,
  }
}

// An event is named by its position in the log. An id of the former kind names no event.
function eventSeq(value: unknown): number {
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) return Number(value)
  if (isUuid(value)) return notFound('Event unavailable')
  return invalid('eventId: Invalid event id')
}

define({
  // POST W/organization/activity
  read_workspace_activity: {
    scope: 'workspace',
    run: (context, input) => activityPage(context.db, context.session, context.workspaceId, activityQuery(input)),
  },

  // GET W/organization/activity/:eventId
  read_activity_changes: {
    scope: 'workspace',
    run: (context, input) => activityChanges(context.db, context.session, context.workspaceId, eventSeq(input.eventId)),
  },

  // GET W/apps/:appId/log?offset=. `offset` is 0 for the newest entries and otherwise the
  // nextOffset of the previous answer: the position in the log that page ended at.
  read_app_log: {
    scope: 'workspace',
    run: (context, input) => {
      if (!isUuid(input.appId)) invalid('appId: Invalid UUID')
      return appLog(context.db, context.session, context.workspaceId, input.appId, whole(input, 'offset', 0, Number.MAX_SAFE_INTEGER, 0), whole(input, 'limit', 1, 100, 25))
    },
  },
})
