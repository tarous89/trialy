// The panel's side of the host bridge: private requests, links to the website and what the
// conversation is told about the screen a person looks at.
import { useCallback, useEffect, useState } from 'react'
import { App } from '@modelcontextprotocol/ext-apps'

export type Json = Record<string, any>
export type View = Json & { workspace?: string | null; screen: string }

export const origin = 'https://platform.trialagents.com'
export const hostName = document.documentElement.dataset.host === 'claude' ? 'Claude' : 'ChatGPT'
export const bridge = new App(
  { name: 'TrialAgents Platform', version: '0.2.0' },
  { availableDisplayModes: ['inline', 'fullscreen'] },
  { autoResize: true },
)
export function openLink(url: string) {
  if (new URL(url, origin).origin === origin) void bridge.openLink({ url: new URL(url, origin).href })
}

async function send(workspace: string, op: string, input: Json, approvalToken?: string) {
  const result = await bridge.callServerTool({
    name: 'platform_workspace_request',
    arguments: { op, input, requestId: crypto.randomUUID(), ...(workspace && { workspace }), ...(approvalToken && { approvalToken }) },
  })
  const data = result.structuredContent as Json
  if (result.isError)
    throw Object.assign(new Error(data?.message ?? 'The request failed. Please try again.'), {
      code: data?.error,
      details: data?.details,
      accountUrl: data?.accountUrl,
    })
  return { data, token: result._meta?.approvalToken }
}
export const request = async (workspace: string, op: string, input: Json = {}) => (await send(workspace, op, input)).data
/** One press of a button: a single-use token for exactly this input, then the change itself. */
export async function approve(workspace: string, op: string, input: Json): Promise<Json> {
  const { token } = await send(workspace, 'begin_approval', { op, input })
  if (typeof token !== 'string') throw Error('Open the review again to approve this change.')
  return (await send(workspace, op, input, token)).data
}

/** The same place on the website. */
export function websiteUrl(v: View, data?: Json): string {
  const at = (params: Json) => origin + '/?' + new URLSearchParams({ workspaceId: v.workspace!, ...params })
  switch (v.screen) {
    case 'app': {
      const url = new URL('/apps/' + v.appId + (v.page ? '/' + v.page : ''), origin)
      url.searchParams.set('workspaceId', v.workspace!)
      for (const k of ['draft', 'recordId']) if (v[k]) url.searchParams.set(k, v[k])
      return url.href
    }
    case 'database':
      return at({ tab: 'database', ...(v.tableId && { tableId: v.tableId }) })
    case 'documents':
      return v.versionId ? origin + '/api/platform/file/document/' + v.versionId + '?workspaceId=' + v.workspace : at({ tab: 'apps' })
    case 'exchange':
      return data?.appId ? origin + '/apps/' + data.appId + '?workspaceId=' + v.workspace : at({ tab: 'apps' })
    case 'activity':
      return at({ tab: 'logs', ...(v.activity?.appId && { appId: v.activity.appId }) })
    case 'reviews':
      return at(v.previewId ? { platformReview: v.previewId } : { tab: 'review' })
    default:
      return at({ tab: { apps: 'apps', templates: 'templates', connectors: 'connectors' }[v.screen] ?? 'home' })
  }
}

/** Tells the conversation where the person is, so that a follow-up means the same thing. */
export function tellConversation(v: View, name: string) {
  if (!v.workspace) return
  const place = Object.fromEntries(['appId', 'tableId', 'versionId', 'page', 'groupId', 'previewId'].flatMap((k) => (v[k] ? [[k, v[k]]] : [])))
  const text = `TrialAgents panel: workspace ${JSON.stringify(name)}, screen ${v.screen}. ${JSON.stringify({ workspace: v.workspace, ...place })}`
  void bridge.updateModelContext({ content: [{ type: 'text', text }] }).catch(() => {})
}

/** Loads the data of a screen. An answer for a screen that was left is dropped. */
export function useLoad<T = Json>(run: () => Promise<T>, deps: unknown[]) {
  const [state, set] = useState<{ of?: string; data?: T; error?: any }>({}),
    [round, again] = useState(0)
  const of = JSON.stringify(deps)
  useEffect(() => {
    let live = true
    run().then(
      (data) => live && set({ of, data }),
      (error) => live && set({ of, error }),
    )
    return () => {
      live = false
    }
  }, [of, round])
  const reload = useCallback(() => again((n) => n + 1), [])
  // An answer belongs to the question it was asked for. A new question starts empty.
  return { ...(state.of === of ? state : {}), reload } as { data?: T; error?: any; reload: () => void }
}
