import { withWorkspaceActivity } from '../../src/shared/WorkspaceActivity.js'
import { workspaceRequestOptions, type WorkspaceRequestOptions } from '../../src/shared/workspace-request.js'

type Input = Record<string, unknown>
type Request = { op: string; workspace?: string; input: Input }

// Components with a named call already speak the router's protocol. Local request
// options stay in the browser. Account-wide reads have no selected workspace.
export function operation(op: string, args: Input = {}): Request {
  const { workspaceId, ...input } = args
  return { op, workspace: typeof workspaceId === 'string' ? workspaceId : undefined, input }
}

const routes: Record<string, string> = {
  'GET /api/me': 'me',
  'GET /api/config': 'read_config',
  'POST /api/account/initialize': 'initialize_account',
  'POST /api/workspaces': 'create_workspace',
  'POST /api/account/profile': 'save_profile',
  'POST /api/support': 'send_support',
  'GET /api/account/home': 'read_account_home',
  'POST /api/account/home': 'read_account_home',
  'GET /api/account/home/revision': 'check_account_home',
  'POST /api/account/home/snapshots': 'read_home_snapshots',
  'POST /api/account/schema': 'read_account_schema',
  'GET /api/account/access': 'read_access_directory',
  'GET /api/account/subscription': 'read_subscription',
  'POST /api/account/subscription/checkout': 'start_subscription_checkout',
  'POST /api/account/subscription/portal': 'open_subscription_portal',
  'POST /api/account/subscription/change': 'change_subscription_plan',
  'POST /api/account/subscription/enterprise': 'request_enterprise_plan',
  'GET /api/invitation': 'read_invitation',
  'POST /api/invitation': 'accept_invitation',
  'GET /members': 'list_members',
  'GET /invitations': 'list_invitations',
  'GET /invitations/resources': 'list_invitation_resources',
  'POST /invitations': 'create_invitation',
  'GET /types': 'list_tables',
  'GET /views': 'list_views',
  'POST /import-check': 'check_import',
  'POST /previews': 'prepare_change',
}

// Only known paths and methods translate. Never send an unmatched URL to the
// host or quietly retry a failed write through the former REST API.
export function translate(path: string, method = 'GET', body?: unknown): Request {
  const [pathname, query] = path.split('?')
  const match = /^\/api\/workspaces\/([^/]+)(\/.*)$/.exec(pathname)
  const workspace = match?.[1]
  const local = match?.[2] ?? pathname
  const key = method + ' ' + local
  const input: Input = Object.fromEntries(new URLSearchParams(query))
  for (const k of ['offset', 'limit']) if (k in input) input[k] = Number(input[k])
  if (body && typeof body === 'object') Object.assign(input, body)
  const route = (op: string, params: Input = {}) => ({ op, workspace, input: { ...input, ...params } })
  if (workspace ? !local.startsWith('/api/') : local.startsWith('/api/')) {
    if (routes[key]) return key === 'POST /previews' ? { op: routes[key], workspace, input: { operation: body } } : route(routes[key])
    const parts = local.split('/').slice(1).map(decodeURIComponent)
    const [entity, id, action, field] = parts
    if (!workspace && entity === 'api' && id === 'previews') {
      if (parts.length === 4 && field === 'commit' && method === 'POST') return route('commit_change', { previewId: action })
      if (parts.length === 3 && method === 'DELETE') return route('discard_preview', { previewId: action })
    }
    if (workspace && entity === 'members' && id) {
      if (parts.length === 2 && method === 'DELETE') return route('remove_member', { userId: id })
      if (parts.length === 3 && method === 'GET' && action === 'removal') return route('read_member_removal', { userId: id })
      if (parts.length === 3 && method === 'POST' && action === 'organization-role') return route('set_organization_role', { userId: id })
    }
    if (workspace && entity === 'invitations' && parts.length === 3 && method === 'POST' && action === 'revoke')
      return route('revoke_invitation', { invitationId: id })
    if (workspace && entity === 'types' && method === 'GET') {
      if (parts.length === 4 && action === 'references') return route('reference_options', { typeId: id, field })
      if (parts.length === 3 && action === 'records') return route('read_records', { typeId: id })
      if (parts.length === 3 && action === 'aggregate') return route('summarize_records', { typeId: id })
    }
    if (workspace && entity === 'records' && parts.length === 3 && action === 'versions' && method === 'GET')
      return route('record_versions', { recordId: id })
  }
  throw new Error('This action is not available in the Platform yet.')
}

export async function post(request: Request, csrf: string, options?: WorkspaceRequestOptions) {
  const response = await fetch('/api/platform', {
    method: 'POST', credentials: 'same-origin', signal: options?.signal,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify({ ...request, requestId: crypto.randomUUID() }),
  })
  const data = await response.json()
  if (!response.ok) {
    const message = (data.message ?? 'This action could not complete') +
      (data.error === 'plan_limit' ? ' An organization owner can upgrade on the Subscription page.' : '')
    throw Object.assign(new Error(message), { status: response.status, code: data.error, details: data.details })
  }
  return data
}

export function client(getCsrf: () => string) {
  return (name: string, args: Input = {}, options?: WorkspaceRequestOptions) =>
    withWorkspaceActivity(() => post(operation(name, args), getCsrf(), options), workspaceRequestOptions(name, args, options))
}

export async function accountRequest(path: string, method: string, body?: unknown) {
  const response = await fetch(path, { method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'Account request failed'), { status: response.status })
  return data
}
