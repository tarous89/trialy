import { useEffect, useState } from 'react'
import { accountRequest } from './transport.js'
import './status.css'

// ChatGPT and Claude as the person sees them: whether their own account has connected each to the
// Platform. Intel's OAuth server knows (GET /api/account/{assistant}?product=platform); a disconnect
// revokes that person's tokens for the Platform there (POST {confirm: true}).
export type AssistantId = 'chatgpt' | 'claude'
export type Connection = boolean | null // null: the status could not be read
export const ASSISTANTS = [
  // The addresses and steps of the public guide (app/shared/platform-information.ts, "connectors").
  { id: 'chatgpt', name: 'ChatGPT', by: 'OpenAI', address: 'https://mcp.trialagents.com/platform/chatgpt', open: 'https://chatgpt.com/',
    steps: ['Choose TrialAgents Platform in ChatGPT’s connector or plugin directory.', 'Select Connect, sign in to TrialAgents and review the access request.'] },
  { id: 'claude', name: 'Claude', by: 'Anthropic', address: 'https://mcp.trialagents.com/platform/claude', open: 'https://claude.ai/new',
    steps: ['Select Connect for TrialAgents Platform in Claude.', 'If your organization uses a custom connector, add it with the address below.', 'Sign in to TrialAgents and review the access request.'] },
] as const

const EVENT = 'trialagents:assistant-connections'
let cache: Promise<Record<AssistantId, Connection>> | null = null
const read = (id: AssistantId) => accountRequest(`/api/account/${id}?product=platform`, 'GET').then(r => r.connected === true, () => null)
function load(fresh = false) {
  if (!cache || fresh) cache = Promise.all([read('chatgpt'), read('claude')]).then(([chatgpt, claude]) => ({ chatgpt, claude }))
  return cache
}

/** The connection of each assistant; undefined while loading. */
export function useAssistantConnections(): Record<AssistantId, Connection> | undefined {
  const [state, setState] = useState<Record<AssistantId, Connection>>()
  useEffect(() => {
    let live = true
    const update = () => void load().then(s => { if (live) setState(s) })
    update()
    window.addEventListener(EVENT, update)
    return () => { live = false; window.removeEventListener(EVENT, update) }
  }, [])
  return state
}

export function refreshAssistantConnections() { void load(true).then(() => window.dispatchEvent(new Event(EVENT))) }

export async function disconnectAssistant(id: AssistantId) {
  await accountRequest(`/api/account/${id}?product=platform`, 'POST', { confirm: true })
  refreshAssistantConnections()
}

export function ConnectionBadge({ state }: { state: Connection | undefined }) {
  const [label, tone] = state === undefined ? ['Checking…', 'muted'] : state === null ? ['Status unknown', 'muted'] : state ? ['Connected', 'on'] : ['Not connected', 'off']
  return <span className={'ty-status-badge ty-status-badge--' + tone}>{label}</span>
}
