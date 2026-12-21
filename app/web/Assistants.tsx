import { useState } from 'react'
import { MyAssistantLimits } from '../../src/shared/AssistantLevels.js'
import './assistants.css'

type Call = (name: string, args?: any) => Promise<any>
const ASSISTANTS = [
  // The addresses and steps of the public guide (app/shared/platform-information.ts, "connectors").
  { id: 'chatgpt', name: 'ChatGPT', by: 'OpenAI', address: 'https://mcp.trialagents.com/platform/chatgpt', open: 'https://chatgpt.com/', how: 'Choose TrialAgents Platform in ChatGPT’s connector directory, select Connect and sign in.' },
  { id: 'claude', name: 'Claude', by: 'Anthropic', address: 'https://mcp.trialagents.com/platform/claude', open: 'https://claude.ai/new', how: 'Select Connect in Claude, or add a custom connector with this address, then sign in.' },
] as const

/**
 * ChatGPT and Claude on the Connectors page. They are not API connectors (TrialAgents does
 * not call them): they connect to TrialAgents through its MCP server and act for the person
 * signed in, within the assistant levels. The person's own limit is set here; the
 * organization maximum is set under Access.
 */
export function PlatformAssistants({ call }: { call: Call }) {
  const [copied, setCopied] = useState('')
  async function copy(id: string, address: string) {
    try { await navigator.clipboard.writeText(address); setCopied(id); setTimeout(() => setCopied(''), 2000) } catch { /* the address stays selectable */ }
  }
  return <section className="ty-ai-assistants" aria-label="AI assistants">
    <div className="ty-head"><h2>AI assistants</h2><p>Use your TrialAgents apps and data from ChatGPT and Claude. Each assistant acts for you and can never do more than you can. <a href="/connectors" target="_blank" rel="noopener noreferrer">Setup guide</a></p></div>
    <div className="ty-ai-assistant-grid">{ASSISTANTS.map(a => <article key={a.id} className="ty-ai-assistant">
      <div className="ty-ai-assistant-head">
        <span className="ty-ai-assistant-logo"><img src={'/platform-assets/assistant-icons/' + a.id + '.svg'} alt="" width="22" height="22" /></span>
        <div><h3>{a.name}</h3><small>by {a.by}</small></div>
        <a className="ty-ai-assistant-open" href={a.open} target="_blank" rel="noopener noreferrer">Open {a.name} ↗</a>
      </div>
      <p>{a.how}</p>
      <div className="ty-ai-assistant-address">
        <code>{a.address}</code>
        <button type="button" onClick={() => void copy(a.id, a.address)} aria-label={'Copy the TrialAgents address for ' + a.name}>{copied === a.id ? 'Copied' : 'Copy'}</button>
      </div>
    </article>)}</div>
    <div className="ty-ai-assistant-limits"><MyAssistantLimits call={call} /></div>
  </section>
}
