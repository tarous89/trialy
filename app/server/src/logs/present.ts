// How a log row is shown: the action names and wording the Logs screen and an app's
// Activity list already know (src/shared/LogsPanel.tsx, AppActivity.tsx), the category,
// who authorised the change, and the before and after of a change as bounded text.
// Nothing here reads the database.

export type Event = {
  seq: number; at: string; user_id: string | null; principal: string | null; app_id: string | null
  action: string; category: string; table_id: string | null; row_id: string | null
  detail: Record<string, any> | null; how: Record<string, any> | null
  changed?: string[]                                  // physical names of the changed columns (the list never carries values)
  changes?: Record<string, unknown> | null            // with values: one event's details, and an app's own log
}
export type Shown = { text: string; truncated: boolean }
export type Change = { field: string; before: Shown; after: Shown }

// The interface's names for what the log calls row.* and project.* (its labels are keyed
// by them). An archive is what a person does when they delete a record; `row.delete` is
// the permanent removal. Any other action is shown under its own name.
const SHOWN_ACTION: Record<string, string> = {
  'row.insert': 'record.created', 'row.update': 'record.updated', 'row.archive': 'record.deleted', 'row.restore': 'record.restored',
  'row.delete': 'record.deleted_permanently', 'row.project': 'record.project_changed',
  'project.create': 'workspace.create_node', 'project.rename': 'workspace.rename_node', 'project.archive': 'workspace.archive_node', 'project.restore': 'project.restored',
}
export const shownAction = (action: string): string => SHOWN_ACTION[action] ?? action

// The category as SQL over `e.action`, for the category filter. The patterns are those the
// Logs screen has always been filtered by, tried in this order; a row change that is
// neither an archive nor a removal is `data`. Row changes are nearly all of a log, so they
// are told by name first and the patterns run for the other events only.
export const CATEGORY_SQL = `case when e.action in ('row.insert', 'row.update', 'row.restore', 'row.project') then 'data' when e.action in ('row.archive', 'row.delete') then 'deletion'
  when e.action ~ '(access|permission|grant|sharing)' then 'access' when e.action ~ '(delet|archiv|remov)' then 'deletion'
  when e.action ~ '(^row[.]|record|field|data)' then 'data' else 'configuration' end`

// The log's own names of the actions whose shown name contains the text, for search.
export const actionsShownAs = (text: string): string[] => Object.entries(SHOWN_ACTION).filter(([, shown]) => shown.includes(text.toLowerCase())).map(([action]) => action)

export const CATEGORIES = ['all', 'automation', 'access', 'deletion', 'data', 'configuration'] as const
export const OUTCOMES = ['all', 'failed', 'succeeded', 'queued', 'running', 'cancelled', 'completed', 'skipped', 'no_update', 'partial', 'blocked', 'waiting', 'unknown'] as const

export const isRowEvent = (event: { action: string }): boolean => event.action.startsWith('row.')
export const outcomeOf = (event: Event): string => (typeof event.detail?.outcome === 'string' && (OUTCOMES as readonly string[]).includes(event.detail.outcome) ? event.detail.outcome : 'succeeded')

// `system` is the worker. It is not called `worker`: the screen prints "automation" for that.
export const originOf = (principal: string | null): string =>
  principal === 'person' ? 'human' : principal === 'chatgpt' || principal === 'claude' ? 'ai' : principal ?? 'system'

// Which assistant made the change, where one did.
export const assistantOf = (principal: string | null): { assistant?: string } =>
  principal === 'chatgpt' ? { assistant: 'ChatGPT' } : principal === 'claude' ? { assistant: 'Claude' } : {}

// Who authorised a change (13.2 item 4). An approval is a person's click on a preview and
// carries the preview id; a direct save by a person is its own authorisation; a trigger-
// written row of an assistant or the worker records none.
export function authorizationOf(event: Event, nameOf: (userId: string | null) => string | null) {
  const how = event.how ?? {}
  const human = event.principal === 'person'
  const kind = how.kind === 'approval' ? 'approval' : how.kind === 'direct' || human ? 'direct_action' : 'unrecorded'
  const by: string | null = typeof how.by === 'string' ? how.by : kind === 'approval' || human ? event.user_id : null
  const id = how.preview ?? how.token ?? how.id ?? null
  return { authorization_kind: kind, authorized_by: nameOf(by), authorized_by_id: by, authorization_id: typeof id === 'string' ? id : null }
}

const LIMIT = 500
export function shown(value: unknown): Shown {
  if (value === null || value === undefined) return { text: 'Not set', truncated: false }
  // A text above 64 KB is kept in the log as its hash and its beginning (10.2).
  if (typeof value === 'object' && (value as { truncated?: unknown }).truncated === true && typeof (value as { start?: unknown }).start === 'string') {
    return { text: (value as { start: string }).start.slice(0, LIMIT), truncated: true }
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return { text: text.slice(0, LIMIT), truncated: text.length > LIMIT }
}
const NOT_RECORDED: Shown = { text: 'Not recorded', truncated: false }

// The changed fields of a row event that the reader may see today, in the table's order.
export function recordChanges(changes: Record<string, unknown> | null | undefined, fields: Map<string, string>): Change[] {
  const out: Change[] = []
  for (const [physical, field] of fields) {
    const change = changes?.[physical]
    if (change === undefined) continue
    if (Array.isArray(change)) { out.push({ field, before: shown(change[0]), after: shown(change[1]) }); continue }
    // A list of links is logged as what one statement added or removed, not as the whole list.
    const { added, removed } = change as { added?: unknown[]; removed?: unknown[] }
    const count = (n: number) => `${n} linked record${n === 1 ? '' : 's'}`
    if (added) out.push({ field, before: NOT_RECORDED, after: { text: `Added ${count(added.length)}`, truncated: false } })
    if (removed) out.push({ field, before: NOT_RECORDED, after: { text: `Removed ${count(removed.length)}`, truncated: false } })
  }
  return out
}

// What an event that is not a row change may tell: a few named facts of its detail, never
// the whole document (plans, settings and ids stay in the log). `detail.changes`, where an
// operation writes it, is {name: [before, after]}; a plain fact has no recorded "before".
const FACTS: Record<string, string> = {
  name: 'Name', description: 'Description', status: 'Status', state: 'Status', role: 'Role', level: 'Access level', enabled: 'Enabled',
  archived: 'Archived', reason: 'Reason', teamDefault: 'Team default', mode: 'Mode', scope: 'Scope',
}
const words = (key: string): string => {
  const text = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}
const plain = (value: unknown): boolean => typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number'

export function eventFacts(detail: Record<string, any> | null): Change[] {
  if (!detail) return []
  const out: Change[] = []
  const changes = detail.changes && typeof detail.changes === 'object' && !Array.isArray(detail.changes) ? detail.changes as Record<string, unknown> : {}
  for (const [key, pair] of Object.entries(changes)) {
    if (Array.isArray(pair) && pair.length === 2) out.push({ field: FACTS[key] ?? words(key), before: shown(pair[0]), after: shown(pair[1]) })
  }
  for (const [key, field] of Object.entries(FACTS)) {
    if (plain(detail[key]) && !(key in changes)) out.push({ field, before: NOT_RECORDED, after: shown(String(detail[key])) })
  }
  return out
}

// One plain line for an app's Activity list, built from the action and a few named facts.
const RECORD: Record<string, string> = {
  'row.insert': 'Added a record', 'row.update': 'Changed a record', 'row.archive': 'Deleted a record', 'row.restore': 'Restored a record',
  'row.delete': 'Deleted a record permanently', 'row.project': 'Changed the project of a record',
}
const APP: Record<string, string> = {
  'app.create': 'Created the app', 'app.created': 'Created the app', 'app.copy': 'Created the app as a copy', 'app.install': 'Installed the app',
  'app.save': 'Saved a new version of the app', 'app.publish': 'Saved a new version of the app', 'app.update': 'Updated the app', 'app.layout': 'Changed the layout of the app',
  'app.rename': 'Renamed the app', 'app.move': 'Moved the app', 'app.archive': 'Archived the app', 'app.restore': 'Restored the app',
  'app.share': 'Shared the app', 'app.shared': 'Shared the app', 'app.unshare': 'Stopped sharing the app', 'app.bindings': 'Changed which tables the app uses',
  'app.command': 'Ran a command in the app', 'app.access_requested': 'Asked for access to the app', 'app.access_request_decided': 'Answered a request for access',
}
const ROLE: Record<string, string> = { owner: 'an owner', editor: 'an editor', viewer: 'a viewer' }

export function describe(event: Event, nameOf: (userId: string | null) => string | null, table: string | null): string {
  const facts = event.detail ?? {}
  if (isRowEvent(event)) return (RECORD[event.action] ?? 'Changed a record') + (table ? ` in ${table}` : '')
  if (/^app[.](role|member)/.test(event.action)) {
    const who = nameOf(facts.user ?? facts.userId ?? facts.member ?? null) ?? 'someone'
    return facts.role === 'none' || facts.removed === true ? `Removed ${who}’s access` : ROLE[facts.role] ? `Made ${who} ${ROLE[facts.role]}` : `Changed ${who}’s role`
  }
  if (/^app[.]team_default/.test(event.action)) {
    const role = facts.teamDefault ?? facts.role
    return role === 'none' ? 'Set the team default to no access' : role === 'viewer' ? 'Set the team default to Viewer' : 'Set the team default to Editor'
  }
  return APP[event.action] ?? 'Made a change in the app'
}
