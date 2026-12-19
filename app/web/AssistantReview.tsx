import { useEffect, useState } from 'react'

type Json = Record<string, any>
type Props = {
  preview: Json
  approve: (op: string, input: Json) => Promise<void>
  open: (url: string) => void
  panel?: boolean
  draftUrl?: string
}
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
      {(publish || install) && <p>Team access · {op.teamRole ?? 'Unchanged'}</p>}
      {(p.shown?.connections ?? op.links ?? []).map((b: Json) => (
        <p key={b.role}>
          {b.label ?? b.role} · {b.table ?? b.mode}
        </p>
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
    [done, saved] = useState(false)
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
        <h2>Change saved</h2>
      ) : p ? (
        <Review
          preview={p}
          open={(url) => location.assign(url)}
          approve={async (op, input) => {
            try {
              await call(op, { workspaceId, ...input })
              saved(true)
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
