import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ConnectionBadge, useAssistantConnections, type AssistantId } from './assistant-connections.js'
import './access-picker.css'

type Option = { id: string; name: string; role?: string }
type Props = { people: Option[]; connections: Option[]; value: string; disabled: boolean; onChange: (id: string) => void }

/**
 * Whose access the Access page shows: a person, or ChatGPT or Claude. An assistant shows whether the
 * signed-in person has connected it; one that is not connected cannot be chosen (connect it under
 * Connectors first). A status that could not be read does not block the choice.
 */
export function AccessSubjectPicker({ people, connections, value, disabled, onChange }: Props) {
  const status = useAssistantConnections()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)
  const usable = (id: string) => !(id in (status ?? {})) || status![id as AssistantId] !== false
  const current = [...people, ...connections].find(o => o.id === value)
  const isAssistant = (id: string) => connections.some(c => c.id === id)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]:not([aria-disabled="true"]),[role="option"]:not([aria-disabled="true"])')?.focus()
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  function choose(id: string) { if (!usable(id)) return; setOpen(false); if (id !== value) onChange(id) }
  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape') { setOpen(false); root.current?.querySelector('button')?.focus(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(list.current?.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  const option = (o: Option) => {
    const assistant = isAssistant(o.id), blocked = assistant && !usable(o.id)
    return <div key={o.id} role="option" tabIndex={-1} aria-selected={o.id === value} aria-disabled={blocked || undefined}
      title={blocked ? `Connect ${o.name} under Connectors to set its access` : undefined}
      className="ty-subject-option" onClick={() => choose(o.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(o.id) } }}>
      {assistant ? <img src={'/platform-assets/assistant-icons/' + o.id + '.svg'} alt="" width="18" height="18" /> : <span className="ty-subject-avatar" aria-hidden="true">{o.name.slice(0, 1)}</span>}
      <span className="ty-subject-name">{o.name}{o.role === 'owner' && <small> · Owner</small>}</span>
      {assistant && <ConnectionBadge state={status?.[o.id as AssistantId]} />}
    </div>
  }
  return <div className="ty-subject-picker" ref={root} onKeyDown={keys}>
    <button type="button" className="ty-subject-button" aria-label="Users and connections" aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
      {current && isAssistant(current.id) ? <img src={'/platform-assets/assistant-icons/' + current.id + '.svg'} alt="" width="18" height="18" /> : <span className="ty-subject-avatar" aria-hidden="true">{current?.name.slice(0, 1) ?? '?'}</span>}
      <span className="ty-subject-name">{current?.name ?? 'Choose'}{current?.role === 'owner' && <small> · Owner</small>}</span>
      {current && isAssistant(current.id) && <ConnectionBadge state={status?.[current.id as AssistantId]} />}
      <svg className="ty-subject-caret" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 8l4 4 4-4" /></svg>
    </button>
    {open && <div className="ty-subject-list" role="listbox" aria-label="Users and connections" ref={list}>
      <div role="group" aria-label="People"><div className="ty-subject-group">People</div>{people.map(option)}</div>
      {connections.length > 0 && <div role="group" aria-label="AI assistants"><div className="ty-subject-group">AI assistants</div>{connections.map(option)}</div>}
    </div>}
  </div>
}
