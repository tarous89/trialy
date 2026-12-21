// Public listing destinations shared by the existing website and the Intel host.
// No account lookup, cookies, client-side app or user-supplied markup is needed.
const policies = {
  privacy: 'https://trialagents.com/privacy-policy',
  terms: 'https://trialagents.com/terms-of-service',
}
const pages = {
  about: {
    title: 'TrialAgents Platform',
    body: `<p>Organize your team’s projects, apps and records in one workspace. Start with a catalog app or build a tracker around a table you already use.</p>
      <h2>Work from the same records</h2>
      <p>Use the website to set who can see or edit each app. Connect ChatGPT or Claude to work with the records you have permission to use.</p>
      <p>Atlas Consulting publishes TrialAgents Platform. See <a href="/connectors">how to connect an assistant</a> or <a href="/support">contact support</a>.</p>
      <a class="action" href="/">Open the platform</a>`,
  },
  connectors: {
    title: 'Connect an assistant',
    body: `<p>Choose TrialAgents Platform in your assistant’s connector or plugin directory. Availability depends on your organization and the assistant you use.</p>
      <h2>ChatGPT</h2><p>Select Connect, sign in to TrialAgents and review the access request. The Platform uses this server address for ChatGPT.</p>
      <code>https://mcp.trialagents.com/platform/chatgpt</code>
      <h2>Claude</h2><p>Select Connect in Claude. If your organization uses a custom connector, use the Claude address below, then sign in and review the access request.</p>
      <code>https://mcp.trialagents.com/platform/claude</code>
      <h2>Check access</h2><p>Ask the assistant to list your workspaces. If one is missing, check the account you connected and confirm your permissions with the workspace owner.</p>`,
  },
  support: {
    title: 'Platform support',
    body: `<p>For help with an app, a connection or signing in, email <a href="mailto:contact@trialagents.com">contact@trialagents.com</a>.</p>
      <h2>What to include</h2><p>Tell us which app and browser or assistant you were using, what you tried, the approximate time and any error message. Remove personal and confidential details first.</p>
      <p>Never send passwords, sign-in links, secret keys or patient information.</p>`,
  },
}

export function platformInformation(section: string): { html: string } | { location: string } | null {
  if (section === 'privacy' || section === 'terms') return { location: policies[section] }
  if (section !== 'about' && section !== 'connectors' && section !== 'support') return null
  const { title, body } = pages[section]
  const links = Object.entries({ about: 'About', connectors: 'Connectors', support: 'Support', privacy: 'Privacy', terms: 'Terms' })
    .map(([key, label]) => `<a href="/${key}"${section === key ? ' aria-current="page"' : ''}>${label}</a>`).join(' ')
  return { html: `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · TrialAgents</title>
    <style>
      *{box-sizing:border-box}body{margin:0 auto;padding:0 6vw;max-width:62rem;background:#f7f9f8;color:#14241c;font:1.07rem/1.6 system-ui,sans-serif}
      header,nav{display:flex;flex-wrap:wrap;gap:.45rem 1.25rem;align-items:center}header{justify-content:space-between;border-bottom:1px solid #cad6ce;padding:1.4rem 0}
      a{color:#075b44;text-underline-offset:.2em}a:focus-visible{outline:3px solid #b65716;outline-offset:4px}header>a{font-weight:750;text-decoration:none;font-size:1.3rem}
      nav{font-size:.94rem}nav [aria-current]{font-weight:700}main{max-width:40rem;margin:clamp(2rem,8vw,5rem) 0}
      h1,h2{line-height:1.15;letter-spacing:-.03em}h1{font-size:clamp(2rem,6vw,3rem)}h2{font-size:1.36rem;margin:2rem 0 .4rem}
      code{display:block;background:#e4eee8;overflow-wrap:anywhere;padding:.8rem;border-radius:.35rem;font-size:.94rem}
      .action{display:inline-block;background:#08583f;color:white;border-radius:.45rem;padding:.7rem 1rem;margin-top:1rem;text-decoration:none}
    </style></head><body><header><a href="/">TrialAgents</a><nav aria-label="Platform information">${links}</nav></header>
    <main><h1>${title}</h1>${body}</main></body></html>` }
}
