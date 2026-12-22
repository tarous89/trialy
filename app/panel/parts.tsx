import { Component, type ReactNode } from 'react'
import { hostName, openLink } from './client.js'

export function Problem({ error, retry }: { error: any; retry?: () => void }) {
  if (!error) return null
  return (
    <section className="notice" role="alert">
      <p>{error.message}</p>
      {error.accountUrl ? (
        <button onClick={() => openLink(error.accountUrl)}>Open account settings</button>
      ) : (
        retry && <button onClick={retry}>Try again</button>
      )}
    </section>
  )
}
export const Loading = () => (
  <p className="quiet" role="status">
    Loading…
  </p>
)
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>
export const Back = ({ children, go }: { children: ReactNode; go: () => void }) => (
  <button className="link" onClick={go}>
    ← {children}
  </button>
)
export const Tag = ({ children }: { children: ReactNode }) => <span className="tag">{children}</span>
export const when = (v: string | null | undefined) =>
  v ? new Date(v.replace(/ (\d\d:\d\d:\d\d\S*?)([+-]\d\d)$/, 'T$1$2:00')).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''
/** Who acted, naming no other assistant. */
export const reader = (who: string | null | undefined) =>
  who && who === hostName.toLowerCase() ? hostName : who === 'chatgpt' || who === 'claude' ? 'another assistant' : 'an assistant'
export const LEVEL: Record<string, string> = { blocked: 'Blocked', view: 'View only', edit: 'Edit' }

/** A fault in one screen leaves the rest of the panel usable. */
export class Boundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <Problem error={{ message: 'This screen could not be shown. Choose another one, or open it on the website.' }} /> : this.props.children
  }
}
