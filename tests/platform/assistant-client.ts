// An assistant connected to the MCP endpoint of one host, for tests: the model's tools, the
// panel's private tool and a person's approval in the panel.
import assert from 'node:assert/strict'
import { asWorkspace } from './host.js'
import { route } from '../../app/server/src/router/route.js'
import type { Database } from '../../app/server/src/db/database.js'
import type { Caller, Platform, Request as Op } from '../../app/server/src/router/types.js'
const { platformHttp } = await import('../../mcp/' + 'http.mjs')

export const hosts = ['chatgpt', 'claude'] as const
export type Host = (typeof hosts)[number]
export const privateTool = 'platform_workspace_request'

export function client(platform: Platform, user: Caller, host: Host) {
  const audience = 'https://mcp.trialagents.com/platform/' + host
  const handle = platformHttp({
    host,
    audience,
    readWidget: async () => '<html>' + host + '</html>',
    authorize: async (token: string, aud: string) =>
      token === host && aud === audience ? { ...user, id: user.userId } : null,
    run: (who: Caller, r: Op) => route(platform, who, r, (e) => console.error(e)),
  })
  const send = (method: string, params: any, token: string = host) =>
    handle(
      new Request(audience, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    )
  async function rpc(method: string, params: any = {}) {
    const res = await send(method, params),
      raw = await res.text()
    assert.equal(res.status, 200, raw.slice(0, 300))
    const message = JSON.parse(
      raw
        .split('\n')
        .find((l: string) => l.startsWith('data:'))
        ?.slice(5) ?? raw,
    )
    assert.ok(message.result, JSON.stringify(message.error))
    return message.result
  }
  const tool = (name: string, args: object) => rpc('tools/call', { name, arguments: args })
  const ok = async (name: string, args: object) => {
    const r = await tool(name, args)
    assert.ok(!r.isError, name + JSON.stringify(r.structuredContent).slice(0, 400))
    assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent)
    return r.structuredContent
  }
  const refused = async (name: string, args: object, error?: string) => {
    const r = await tool(name, args)
    assert.ok(r.isError, name + ' was accepted: ' + JSON.stringify(r.structuredContent).slice(0, 300))
    if (error) assert.equal(r.structuredContent.error, error, JSON.stringify(r.structuredContent))
    return r.structuredContent
  }
  // What the panel does when a person presses the button of a review.
  const press = async (workspace: string, op: string, input: object) => {
    const begun = await tool(privateTool, { workspace, op: 'begin_approval', input: { op, input } })
    return tool(privateTool, { workspace, op, input, approvalToken: begun._meta?.approvalToken })
  }
  const approve = async (workspace: string, reviewId: string) => {
    const p = await ok(privateTool, { workspace, op: 'read_panel_preview', input: { previewId: reviewId } })
    const op = p.family === 'schema' ? 'commit_change' : 'confirm_workspace_change'
    const r = await press(workspace, op, { previewId: p.id, digest: p.digest, confirmed: true })
    assert.ok(!r.isError, JSON.stringify(r.structuredContent))
    return r.structuredContent.value ?? r.structuredContent
  }
  return { host, send, rpc, tool, ok, refused, press, approve }
}

// Everything stored for a workspace: its own schema and every shared table that carries its ID.
export const snapshot = (db: Database, workspace: string, except: string[] = []): Promise<Record<string, string>> =>
  asWorkspace(db, workspace, async (tx) => {
    const [{ schema_name }] = await tx.unsafe('select schema_name from platform.workspaces where id=$1', [workspace])
    const tables = await tx.unsafe(
      `select n.nspname s, c.relname t from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where c.relkind in ('r','p') and has_table_privilege(c.oid,'select') and (n.nspname=$1 or n.nspname='platform' and exists
         (select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='workspace_id' and not a.attisdropped)) order by 1,2`,
      [schema_name],
    )
    const out: Record<string, string> = {}
    for (const { s, t } of tables) {
      if (except.includes(String(t))) continue
      const [r] = await tx.unsafe(
        `select count(*)||':'||coalesce(md5(string_agg(x.r,'|' order by x.r)),'') h from (select q::text r from "${s}"."${t}" q ${s === 'platform' ? 'where workspace_id=$1' : ''}) x`,
        s === 'platform' ? [workspace] : [],
      )
      out[s === 'platform' ? String(t) : 'workspace.' + t] = String(r.h)
    }
    return out
  })
