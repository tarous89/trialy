import React, { useState } from 'react'
import { accountRequest } from './transport.js'
import { forgetLastKnown } from '../../src/shared/last-known.js'

// Intel rotates the current session on a password change. Reload so the website
// retrieves the CSRF token for the new session before another write.
export function Password() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <section className="settings-card"><div>
    <h2>Account security</h2>
    <form onSubmit={async event => {
      event.preventDefault()
      const fields = new FormData(event.currentTarget)
      setBusy(true)
      setError('')
      try {
        await accountRequest('/api/auth/password', 'POST', Object.fromEntries(fields))
        forgetLastKnown()
        location.reload()
      } catch (e) { setError((e as Error).message); setBusy(false) }
    }}>
      <p>Changing your password signs you out on your other devices.</p>
      <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" required /></label>
      <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={8} maxLength={256} required /></label>
      <button className="ty-button" disabled={busy}>Change password</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </div></section>
}
