import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../../src/shared/ui/Icon.js'
import { AREAS, LABEL, LEVELS, LevelSelect, RANK, useAssistantLevels, type Level } from '../../src/shared/AssistantLevels.js'
import { ASSISTANTS, ConnectionBadge, disconnectAssistant, refreshAssistantConnections, useAssistantConnections, type AssistantId } from './assistant-connections.js'
import './connectors.css'

type Call = (name: string, args?: any) => Promise<any>
type Assistant = (typeof ASSISTANTS)[number]
type Props = { connections: any[]; loading: boolean; query: string; offset: number; open: (id: string) => void; call: Call }

/**
 * The Platform's Connectors list: one card per connector, the same for every kind. ChatGPT and Claude
 * come first; each shows whether the signed-in person has connected it, with Connect or Disconnect.
 * An API connector shows whether it works and opens its settings. Steps, addresses and the person's own
 * limits are in a dialog, not on the card.
 */
export function PlatformConnectorList({ connections, loading, query, offset, open, call }: Props) {
  const status = useAssistantConnections()
  const [dialog, setDialog] = useState<{ kind: 'connect' | 'details' | 'disconnect'; assistant: Assistant } | null>(null)
  const q = query.trim().toLowerCase()
  const assistants = offset === 0 ? ASSISTANTS.filter(a => !q || `${a.name} ${a.by} ai assistant`.toLowerCase().includes(q)) : []
  const host = (url: string) => { try { return new URL(url).host } catch { return url } }
  return <>
    <div className="ty-connector-cards">
      {assistants.map(a => {
        const state = status?.[a.id as AssistantId]
        return <ConnectorCard key={a.id} name={a.name} kind={`AI assistant · ${a.by}`}
          logo={<img src={'/platform-assets/assistant-icons/' + a.id + '.svg'} alt="" width="22" height="22" />}
          badge={<ConnectionBadge state={state} />}
          description={`Use your apps and data from ${a.name}. It works for you and never does more than you can.`}
          actions={state ? <>
            <button type="button" className="ty-button" onClick={() => setDialog({ kind: 'details', assistant: a })}>Details</button>
            <button type="button" className="ty-button ty-connector-danger" onClick={() => setDialog({ kind: 'disconnect', assistant: a })}>Disconnect</button>
          </> : <button type="button" className="ty-button ty-button--primary" onClick={() => setDialog({ kind: 'connect', assistant: a })}>Connect</button>} />
      })}
      {!loading && connections.map(c => <ConnectorCard key={c.id} name={c.name} kind={'API connector · ' + host(c.baseUrl ?? '')}
        logo={<Icon name="chain" size={20} />}
        badge={!c.enabled ? <span className="ty-status-badge ty-status-badge--off">Disabled</span>
          : c.credentialStatus === 'missing' ? <span className="ty-status-badge ty-status-badge--warn">Needs credentials</span>
          : <span className="ty-status-badge ty-status-badge--on">Enabled</span>}
        description={c.description || `Calls ${host(c.baseUrl ?? '')} for your apps.`}
        actions={<button type="button" className="ty-button" aria-label={'Open ' + c.name} onClick={() => open(c.id)}>{c.canManage ? 'Manage' : 'Open'}</button>} />)}
    </div>
    {loading && <p role="status">Loading connectors…</p>}
    {!loading && !assistants.length && !connections.length && <p className="ty-empty">No connectors to show.</p>}
    {dialog?.kind === 'connect' && <ConnectDialog assistant={dialog.assistant} onClose={() => { setDialog(null); refreshAssistantConnections() }} />}
    {dialog?.kind === 'details' && <DetailsDialog assistant={dialog.assistant} call={call} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'disconnect' && <DisconnectDialog assistant={dialog.assistant} onClose={() => setDialog(null)} />}
  </>
}

/** One connector, whatever its kind: who it is, its status, one line on what it does and its actions. */
export function ConnectorCard({ name, kind, logo, badge, description, actions }: { name: string; kind: string; logo: ReactNode; badge: ReactNode; description: string; actions: ReactNode }) {
  return <article className="ty-connector-card" aria-label={name}>
    <div className="ty-connector-card-top">
      <span className="ty-connector-logo">{logo}</span>
      <div className="ty-connector-title"><h3>{name}</h3><small>{kind}</small></div>
      {badge}
    </div>
    <p>{description}</p>
    <div className="ty-connector-card-actions">{actions}</div>
  </article>
}

function Dialog({ label, onClose, children, footer, role = 'dialog' }: { label: string; onClose: () => void; children: ReactNode; footer: ReactNode; role?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal?.(); }, [])
  return <dialog ref={ref} className="ty-connector-dialog" role={role} aria-label={label} onCancel={e => { e.preventDefault(); onClose() }}>
    <div className="ty-connector-dialog-head"><h2>{label}</h2><button type="button" className="ty-connector-dialog-close" aria-label="Close" onClick={onClose}>×</button></div>
    <div className="ty-connector-dialog-body">{children}</div>
    <div className="ty-connector-dialog-foot">{footer}</div>
  </dialog>
}

function Address({ assistant }: { assistant: Assistant }) {
  const [copied, setCopied] = useState(false)
  async function copy() { try { await navigator.clipboard.writeText(assistant.address); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* the address stays selectable */ } }
  return <div className="ty-connector-address"><code>{assistant.address}</code>
    <button type="button" className="ty-button" onClick={() => void copy()} aria-label={'Copy the TrialAgents address for ' + assistant.name}>{copied ? 'Copied' : 'Copy'}</button></div>
}

function ConnectDialog({ assistant, onClose }: { assistant: Assistant; onClose: () => void }) {
  return <Dialog label={'Connect ' + assistant.name} onClose={onClose} footer={<>
    <a className="ty-button" href="/connectors" target="_blank" rel="noopener noreferrer">Setup guide</a>
    <button type="button" className="ty-button" onClick={onClose}>Done</button>
    <a className="ty-button ty-button--primary" href={assistant.open} target="_blank" rel="noopener noreferrer">Open {assistant.name} ↗</a>
  </>}>
    <ol className="ty-connector-steps">{assistant.steps.map(s => <li key={s}>{s}</li>)}</ol>
    <p className="ty-connector-label">TrialAgents address for {assistant.name}</p>
    <Address assistant={assistant} />
    <p className="ty-connector-note">{assistant.name} works for you and never does more than you can. Its status here updates once you have signed in.</p>
  </Dialog>
}

function DetailsDialog({ assistant, call, onClose }: { assistant: Assistant; call: Call; onClose: () => void }) {
  return <Dialog label={assistant.name} onClose={onClose} footer={<>
    <button type="button" className="ty-button" onClick={onClose}>Close</button>
    <a className="ty-button ty-button--primary" href={assistant.open} target="_blank" rel="noopener noreferrer">Open {assistant.name} ↗</a>
  </>}>
    <YourLimit assistant={assistant} call={call} />
    <p className="ty-connector-label">TrialAgents address for {assistant.name}</p>
    <Address assistant={assistant} />
  </Dialog>
}

/** The signed-in person's own limit for one assistant: never above what the organization allows. */
function YourLimit({ assistant, call }: { assistant: Assistant; call: Call }) {
  const { data, error, busy, change } = useAssistantLevels(call, 'set_my_assistant_limit', (name, area, level) => `${name} is now ${LABEL[level]} for ${area.toLowerCase()} when it works for you`)
  const x = data?.assistants?.find((a: any) => a.id === assistant.id)
  if (data?.unavailable) return null
  return <section className="ty-connector-limit" aria-label={`What ${assistant.name} may do for you`} aria-busy={busy}>
    <h3>What {assistant.name} may do for you</h3>
    {error ? <p role="alert">{error}</p> : !x ? <p role="status">Loading…</p> : <div className="ty-connector-limit-grid">
      {AREAS.map(a => {
        const most = x.maximum[a.id] as Level, mine = x.mine[a.id] as Level, shown = RANK[mine] < RANK[most] ? mine : most
        return <label key={a.id}><span>{a.name}<small>{a.what}</small></span>
          {data.canSetMine ? <LevelSelect label={`${assistant.name}: ${a.name}`} value={shown} options={LEVELS.filter(l => RANK[l] <= RANK[most])} disabled={busy} onChange={level => void change(x, x.mine, a.id, level)} /> : <b>{LABEL[shown]}</b>}
          {most !== 'edit' && <small>Your organization allows {LABEL[most]} at most</small>}</label>
      })}
    </div>}
  </section>
}

function DisconnectDialog({ assistant, onClose }: { assistant: Assistant; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function confirm() { setBusy(true); setError(''); try { await disconnectAssistant(assistant.id); onClose() } catch (e) { setError((e as Error).message); setBusy(false) } }
  return <Dialog role="alertdialog" label={'Disconnect ' + assistant.name + '?'} onClose={onClose} footer={<>
    <button type="button" className="ty-button" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="ty-button ty-connector-danger-solid" disabled={busy} onClick={() => void confirm()}>{busy ? 'Disconnecting…' : 'Disconnect'}</button>
  </>}>
    <p>{assistant.name} loses access to TrialAgents for your account until you connect it again. Your apps, data and settings stay as they are.</p>
    {error && <p role="alert">{error}</p>}
  </Dialog>
}
