import { useEffect, useState } from 'react'

type Json = Record<string, any>
type Props = { workspaceId: string; call: (name: string, args: Json) => Promise<any> }

// Merges are requested in ChatGPT or Claude and approved on the website. This is the only place a
// merge can be undone, so an organization owner sees it in Database while one can still be recovered.
export function MergeRecovery({ workspaceId, call }: Props) {
  const [merges, setMerges] = useState<Json[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    call('schema_history', { workspaceId }).then(h => { if (live) setMerges(h.merges) }).catch(e => { if (live) setError(e.message) })
    return () => { live = false }
  }, [call, workspaceId])
  async function review(requestId: string) {
    setBusy(true); setError('')
    try {
      const { schemaVersion } = await call('describe_schema', { workspaceId })
      const p = await call('plan_schema_change', { workspaceId, steps: [{ kind: 'restore_merge', requestId }], schemaVersion })
      location.assign('/?workspaceId=' + workspaceId + '&platformReview=' + p.id)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }
  if (!merges.length && !error) return null
  return <section aria-label="Recent merges" style={{ padding: '10px 20px', maxHeight: '30vh', overflow: 'auto' }}>
    {error && <p role="alert">{error}</p>}
    {merges.map(m => <div key={m.requestId}>
      {m.label} · Merged {m.kind} · Can be undone until {new Date(m.expiresAt).toLocaleDateString()}{' '}
      <button className="ty-button ty-button--secondary" disabled={busy} onClick={() => review(m.requestId)}>Review undo</button>
    </div>)}
  </section>
}
