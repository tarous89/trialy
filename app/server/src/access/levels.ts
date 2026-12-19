// Assistant levels (9.1 rule 5; decision A4): what ChatGPT and Claude may do with data and
// with apps. The organization sets a maximum for everyone; each person may set a lower
// limit for themselves; what applies is the lower of the two.
import { invalid } from '../db/errors.js'
import type { AssistantLevel } from './snapshot.js'
import { ASSISTANTS, IN_WORKSPACE, lowerLevel, NAME, W, type Assistant, type Levels } from './state.js'

const LEVELS: AssistantLevel[] = ['blocked', 'view', 'edit']
const LEVEL_NAMES = [{ id: 'edit', name: 'Edit' }, { id: 'view', name: 'View only' }, { id: 'blocked', name: 'Blocked' }]
const OWNER = "current_setting('platform.org_role', true) = 'owner'"

type Loaded = {
  workspace: { id: string; accessVersion: number; orgRole: 'owner' | 'member' | null; maxima: Record<Assistant, Levels> }
  people: { id: string; name: string }[]
  limits: { user_id: string; assistant: Assistant; data: AssistantLevel; apps: AssistantLevel }[]
}

// Everyone reads the maxima and their own limit; an owner also reads everybody's limits.
export const LEVELS_SQL = `select json_build_object('workspace', platform.request_workspace(),
  'people', coalesce((select json_agg(json_build_object('id', p.user_id, 'name', ${NAME}) order by ${NAME}, p.user_id) from platform.org_people() p where ${OWNER} and ${IN_WORKSPACE}), '[]'::json),
  'limits', coalesce((select json_agg(json_build_object('user_id', l.user_id, 'assistant', l.assistant, 'data', l.data_level, 'apps', l.apps_level))
     from platform.assistant_limits l where l.workspace_id = ${W} and (${OWNER} or l.user_id = platform.args()->>'user')), '[]'::json)) as r`

// The change is at platform.args()->'levels'. The function decides who may (33-access.sql).
export const SET_MAXIMUM_SQL = `with m as (select platform.set_assistant_maximum(a->>'assistant', a->>'data', a->>'apps') as done from (select platform.args()->'levels' as a) x)
select json_build_object('log', case when (m.done->>'changed')::boolean then platform.log('access.assistant_maximum', m.done) end) as r from m`

export const SET_MINE_SQL = `with was as (select (select json_build_object('data', l.data_level, 'apps', l.apps_level) from platform.assistant_limits l
      where l.workspace_id = ${W} and l.user_id = platform.args()->>'user' and l.assistant = a->>'assistant') as levels, a from (select platform.args()->'levels' as a) x),
  put as (insert into platform.assistant_limits(workspace_id, user_id, assistant, data_level, apps_level)
    select ${W}, platform.args()->>'user', a->>'assistant', a->>'data', a->>'apps' from was
    on conflict (workspace_id, user_id, assistant) do update set data_level = excluded.data_level, apps_level = excluded.apps_level returning *)
select json_build_object('log', platform.log('access.assistant_limit', jsonb_build_object('assistant', put.assistant, 'from', was.levels, 'to', jsonb_build_object('data', put.data_level, 'apps', put.apps_level)))) as r from put, was`

export function parseLevels(input: Record<string, unknown>): { assistant: Assistant; data: AssistantLevel; apps: AssistantLevel } {
  if (input.assistant !== 'chatgpt' && input.assistant !== 'claude') invalid('assistant: Invalid option: expected one of "chatgpt"|"claude"')
  for (const key of ['data', 'apps']) if (!LEVELS.includes(input[key] as AssistantLevel)) invalid(`${key}: Invalid option: expected one of "blocked"|"view"|"edit"`)
  return { assistant: input.assistant as Assistant, data: input.data as AssistantLevel, apps: input.apps as AssistantLevel }
}

// `onWebsite`: levels are changed by a person on the website only (13.2).
export function levelsAnswer(loaded: Loaded, viewerId: string, onWebsite: boolean) {
  const owner = loaded.workspace.orgRole === 'owner'
  const limit = (userId: string, assistant: Assistant): Levels => {
    const row = loaded.limits.find(l => l.user_id === userId && l.assistant === assistant)
    return { data: row?.data ?? 'edit', apps: row?.apps ?? 'edit' }
  }
  return {
    workspaceId: loaded.workspace.id, version: Number(loaded.workspace.accessVersion), canSetMaximum: owner && onWebsite, canSetMine: onWebsite, levels: LEVEL_NAMES,
    assistants: ASSISTANTS.map(a => {
      const maximum = loaded.workspace.maxima[a.id], mine = limit(viewerId, a.id)
      return { id: a.id, name: a.name, maximum, mine, effective: { data: lowerLevel(maximum.data, mine.data), apps: lowerLevel(maximum.apps, mine.apps) } }
    }),
    ...(owner ? { people: loaded.people.map(p => ({ id: p.id, name: p.name, limits: Object.fromEntries(ASSISTANTS.map(a => [a.id, limit(p.id, a.id)])) })) } : {}),
  }
}
