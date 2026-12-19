import { useCallback, useEffect, useState } from 'react'
import { NativeApp } from './NativeApp.js'
import { post, operation } from './transport.js'
import { exchangeCall } from './external.js'

function SignIn() {
  return (
    <a className="primary" href={'/auth?return=' + encodeURIComponent(location.pathname + location.search)}>
      Sign in to TrialAgents
    </a>
  )
}
export function Shared() {
  const [items, setItems] = useState<any[]>(),
    [error, setError] = useState(''),
    [signedOut, setSignedOut] = useState(false)
  useEffect(() => {
    post(operation('list_shared_with_me'), '')
      .then((r) => setItems(r.items))
      .catch((e) => (e.status === 401 ? setSignedOut(true) : setError(e.message)))
  }, [])
  async function create() {
    try {
      const me = await post(operation('me'), '')
      await post(operation('initialize_account'), me.csrf)
      location.assign('/')
    } catch (e: any) {
      setError(e.message)
    }
  }
  return (
    <main className="settings-card" style={{ maxWidth: 820, margin: '8vh auto', padding: 24 }}>
      <h1>Shared with me</h1>
      {signedOut ? (
        <SignIn />
      ) : items ? (
        <>
          {!items.length && <p>No shared items yet. Open an invitation and verify your email to see it here.</p>}
          <ul className="preview-list">
            {items.map((r) => (
              <li key={r.link}>
                <a href={r.link}>
                  <strong>{r.title}</strong>
                </a>
                <small>
                  {r.organization} · {r.kind} · {r.state}
                  {r.endDate ? ' · Ends ' + new Date(r.endDate).toLocaleDateString() : ''}
                </small>
              </li>
            ))}
          </ul>
          <button onClick={create}>Create your own workspace</button>
        </>
      ) : (
        !error && <p role="status">Loading…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  )
}
export function SharedApp() {
  const [info, setInfo] = useState<any>(),
    [error, setError] = useState(''),
    [signIn, setSignIn] = useState(false)
  const shareId = new URLSearchParams(location.search).get('id')
  const [token] = useState(
    () =>
      location.hash.slice(1) ||
      (location.pathname === '/join-app' ? (sessionStorage.getItem('trialagents.invite') ?? '') : ''),
  )
  const call = useCallback(
    (op: string, input: Record<string, unknown>) => exchangeCall('/shared-app/call', { op, input, shareId }, token),
    [shareId, token],
  )
  const open = useCallback(
    (accept: boolean) =>
      exchangeCall(accept ? '/shared-app/accept' : '/shared-app', { shareId }, token)
        .then((r) => {
          if (!r.accept) sessionStorage.removeItem('trialagents.invite')
          setInfo(r)
        })
        .catch((e) => {
          if (e.status === 401) {
            sessionStorage.setItem('trialagents.invite', token)
            setSignIn(true)
          } else setError(e.message)
        }),
    [token, shareId],
  )
  useEffect(() => {
    void open(false)
  }, [open])
  if (info && !info.accept)
    return <NativeApp csrf="" call={call} workspaceId={info.workspaceId} appId={info.appId} shared />
  return (
    <main className="settings-card" style={{ maxWidth: 600, margin: '8vh auto', padding: 24 }}>
      <h1>{info?.name ?? 'Shared app'}</h1>
      {signIn ? (
        <SignIn />
      ) : info?.accept ? (
        <>
          <p>You have been invited as a {info.role}. This app runs custom code.</p>
          <button onClick={() => open(true)}>Accept invitation</button>
        </>
      ) : (
        !error && <p>Opening app…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  )
}
export function ReportAbuse() {
  const [message, setMessage] = useState(''),
    [sent, setSent] = useState(false),
    [error, setError] = useState('')
  return (
    <main className="settings-card" style={{ maxWidth: 600, margin: '8vh auto', padding: 24 }}>
      <h1>Report abuse</h1>
      {sent ? (
        <p role="status">Thank you. Your report was recorded.</p>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              await exchangeCall('/report-abuse', {
                emailId: new URLSearchParams(location.search).get('email'),
                reason: message,
              })
              setSent(true)
            } catch (e: any) {
              setError(e.message)
            }
          }}
        >
          <label>
            What happened?
            <textarea required maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
          <button>Send report</button>
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </main>
  )
}
