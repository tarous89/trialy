import { platformBuild } from './build.js'
// Keep the old site on its own endpoints. A link credential is never in the request URL.
export function externalFetch(path: string, options: RequestInit = {}) {
  if (!platformBuild) return fetch(path, options)
  const headers = new Headers(options.headers)
  return fetch('/api/platform/external', {
    method: 'POST',
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path,
      method: options.method ?? 'GET',
      token: headers.get('X-Trialy-Exchange') ?? headers.get('X-Trialy-Link'),
      session: headers.get('X-Trialy-Exchange-Session'),
      body: options.body ? JSON.parse(String(options.body)) : undefined,
    }),
  })
}
export async function exchangeCall(path: string, body: unknown, token?: string) {
  const response = await externalFetch(path, {
    method: 'POST',
    headers: { 'X-Trialy-Link': token ?? '' },
    body: JSON.stringify(body),
  })
  const value = await response.json()
  if (!response.ok) throw Object.assign(Error(value.message), { status: response.status })
  return value
}
