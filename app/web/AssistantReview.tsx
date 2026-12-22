import { useEffect, useState } from 'react'

type Json = Record<string, any>
type Props = {
  preview: Json
  approve: (op: string, input: Json) => Promise<void>
  open: (url: string) => void
  panel?: boolean
  draftUrl?: string
}
const MODES: Record<string, string> = { create: 'Create', skip: 'Skip', read: 'Reuse for reading', write: 'Reuse for editing' }
const TEAM: Record<string, string> = { none: 'Only me', viewer: 'Team can view', editor: 'Team can edit' }
export function Review({ preview: p, approve, open, panel, draftUrl }: Props) {
  const [saving, setSaving] = useState(false)
  const op = p.operation ?? p.body
  const publish = p.kind === 'publish_app',
    install = p.kind === 'install_app',
    sharing = p.kind === 'sharing',
    connector = p.kind === 'invoke'
  const title = publish
    ? 'Publish app'
    : install
      ? 'Install app'
      : connector
        ? 'Run connector'
        : p.kind.replaceAll('_', ' ')
  const label = p.shown?.name ?? p.shown?.title ?? op.name ?? op.request?.url
  const action = sharing
    ? 'confirm_app_service_review'
    : connector
      ? 'confirm_connector_review'
      : p.family === 'data'
        ? 'commit_change'
        : 'confirm_workspace_change'
  const batch: Json[] = p.shown?.review?.recipients ?? p.shown?.recipients ?? []
  const input = {
    ...(connector || sharing ? { reviewId: p.id } : { previewId: p.id }),
    digest: p.digest,
    confirmed: true,
  }
  return (
    <section className="assistant-review">
      <h2>{sharing ? 'Share app' : title}</h2>
      {sharing && (
        <p>
          {op.email ?? 'Anyone with the link'} · {op.mode} · {op.days} days
        </p>
      )}
      <h3>{label}</h3>
      {p.shown?.effect && <p>{p.shown.effect}</p>}
      {p.kind === 'schema_change' && p.shown?.impact && (
        <>
          <p>
            {op.steps.map((s: Json) => s.kind.replaceAll('_', ' ')).join(', ')} · {p.shown.impact.rows} affected rows ·{' '}
            {p.shown.impact.apps.length} connected apps · {p.shown.impact.views.length} saved views
          </p>
          {p.shown.impact.background && <p>This change will run in the background.</p>}
          {p.shown.impact.fullRevert === false && (
            <p role="alert">
              Some items changed after the merge. Only archived items will return. Current values and app connections
              will stay in place.
            </p>
          )}
          {p.shown.impact.fullRevert === true && (
            <p>This restores the archived items and reverses the merge, including app connections and links.</p>
          )}
          {p.shown.impact.peopleGainingAccess.length > 0 && (
            <p role="alert">
              {p.shown.impact.peopleGainingAccess.length} people will gain access to the merged data. Check their IDs
              below.
            </p>
          )}
        </>
      )}
      {publish && (
        <>
          <p>Only publish code you trust. Review the draft and its permissions before publishing.</p>
          {draftUrl && <button onClick={() => open(draftUrl)}>Open draft on website</button>}
        </>
      )}
      {publish && p.shown?.permissions && (
        <p>
          Documents · {p.shown.permissions.documents} · Email · {p.shown.permissions.email ? 'Yes' : 'No'} · Connectors
          · {p.shown.permissions.connectors.length} · Exchange · {p.shown.permissions.exchange ? 'Yes' : 'No'}
        </p>
      )}
      {(publish || install) && <p>Access · {TEAM[op.teamRole] ?? 'Unchanged'}</p>}
      {(p.shown?.connections ?? op.links ?? []).map((b: Json) => (
        <p key={b.role}>
          {b.label ?? b.role} · {b.table ?? MODES[b.mode] ?? b.mode}
        </p>
      ))}
      {batch.map((r: Json, n: number) => (
        <details key={n}>
          <summary>
            To {r.to} · {r.subject}
          </summary>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.text}</pre>
        </details>
      ))}
      {p.shown?.removed?.length > 0 && <p>Fields to archive · {p.shown.removed.join(', ')}</p>}
      {connector && (
        <p>
          {op.request.method} {op.request.url}
        </p>
      )}
      <details open={!publish && !install}>
        <summary>Review details</summary>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {JSON.stringify({ change: op, impact: p.shown }, null, 2)}
        </pre>
      </details>
      {panel && p.websiteOnly ? (
        <button onClick={() => open(p.reviewUrl)}>Review on website</button>
      ) : (
        <button
          className="primary"
          disabled={saving}
          onClick={async () => {
            setSaving(true)
            try {
              await approve(action, input)
            } finally {
              setSaving(false)
            }
          }}
        >
          {saving
            ? 'Saving…'
            : publish
              ? 'Approve and publish'
              : install
                ? 'Approve and install'
                : connector
                  ? 'Approve and run'
                  : 'Approve change'}
        </button>
      )}
    </section>
  )
}

export function WebsiteReview({
  call,
  workspaceId,
  previewId,
}: {
  call: (name: string, args: Json) => Promise<any>
  workspaceId: string
  previewId: string
}) {
  const [p, set] = useState<Json>(),
    [error, notice] = useState(''),
    [done, saved] = useState<Json>()
  useEffect(() => {
    if (done?.status !== 'applying') return
    const timer = setInterval(
      () =>
        call('schema_job', { workspaceId, previewId })
          .then(saved)
          .catch((e) => notice(e.message)),
      2000,
    )
    return () => clearInterval(timer)
  }, [done?.status, call, workspaceId, previewId])
  useEffect(() => {
    call('read_panel_preview', { workspaceId, previewId })
      .then(set)
      .catch((e) => notice(e.message))
  }, [call, workspaceId, previewId])
  return (
    <main className="ty-content" style={{ maxWidth: 760, margin: '32px auto', padding: 24, overflow: 'auto' }}>
      <a href="/">TrialAgents</a>
      {error && <p role="alert">{error}</p>}
      {done ? (
        <>
          <h2>
            {done.status === 'applying'
              ? 'Applying change…'
              : done.status === 'failed'
                ? 'Change failed. Review the current schema and try again.'
                : 'Change saved'}
          </h2>
          {done.objects?.[0]?.reverted === false && (
            <p>Archived items restored. Later edits and app connections were kept.</p>
          )}
          {p?.kind === 'schema_change' && <a href={'/?tab=database&workspaceId=' + workspaceId}>Return to Database</a>}
        </>
      ) : p ? (
        <Review
          preview={p}
          open={(url) => location.assign(url)}
          approve={async (op, input) => {
            try {
              saved((await call(op, { workspaceId, ...input })) ?? { status: 'saved' })
            } catch (e: any) {
              notice(e.message)
            }
          }}
        />
      ) : (
        !error && <p>Loading review…</p>
      )}
    </main>
  )
}
