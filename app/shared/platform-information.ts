// Public listing, setup, support and legal pages of TrialAgents Platform, with the structure and style of the
// Outsource, Fundraise, Feasibility and CTIS information pages. Served without signing in at
// platform.trialagents.com/<section> by the existing website and by the Intel host, and linked from both plugin
// packages. No account lookup, cookies, client-side app or user-supplied markup is needed.
// Each statement in `privacy` was checked against the code: change both together.
const publisher = 'Atlas Consulting'
const address = 'Grunewaldstr. 12, 10823 Berlin, Germany'
const email = 'contact@trialagents.com'
const base = 'https://platform.trialagents.com/'
const updated = { date: '2026-12-23', label: '23 December 2026' }

const pages = {
  about: {
    title: 'TrialAgents Platform',
    description: 'One workspace for a biotech team’s apps, records and documents, in ChatGPT, Claude or the TrialAgents app.',
    body: `
      <p>Start with one of 16 catalog apps, or ask your assistant to build one around the way your team works. The catalog covers development programs, cash runway, fundraising and investor updates, contracts, CRO selection, data rooms and partnerships, and radars for deals, funding, literature, markets, patents, competing pipelines, regulation and trials.</p>
      <p>Apps in a workspace share one database. Before an app is installed, you choose which existing tables it can use and where it needs its own. A milestone that a colleague adds in the browser is the same record your assistant reads.</p>
      <p>Work as a team. Owners invite members and set who can view or edit each app and table. Each person sets what ChatGPT and Claude may do for them, within their own permissions. The activity log shows who changed what, when, and through which app or assistant.</p>
      <p>Ask people outside your team for documents and answers, or share a room of documents with them. They open a link and see only what was shared with them.</p>
      <p>Your assistant can save record changes and send an email when you ask it to. Installing or publishing an app, changing the structure of the database, sharing an app, changing access and writing to a connected service wait for a person to review and approve them. Your assistant may also ask you to confirm an action according to your account and workspace settings.</p>
      <p>Connect your TrialAgents account to return to the same workspace in your browser or assistant.</p>`,
  },
  connectors: {
    title: 'Platform connector guide',
    description: 'Connect ChatGPT or Claude to your Platform workspace and check what your account can do.',
    body: `
      <h2>Before you connect</h2>
      <p>Use the TrialAgents account that owns the workspace or received its invitation. Your assistant workspace may also require an administrator to enable connectors.</p>
      <h2 id="chatgpt">Connect ChatGPT</h2>
      <p>Open Plugins and select TrialAgents Platform if it is available to your workspace. Choose Connect and sign in to TrialAgents. If you are setting up a custom MCP connection, select Add custom MCP server and enter <code>https://mcp.trialagents.com/platform/chatgpt</code>. Choose OAuth and complete the sign-in prompt.</p>
      <h2 id="claude">Connect Claude</h2>
      <p>Open Customize → Connectors and select TrialAgents Platform if available. For a custom connection, add a remote connector with <code>https://mcp.trialagents.com/platform/claude</code>. If you are asked to choose an OAuth client for manual setup, choose automatic registration. Select Connect and sign in to TrialAgents.</p>
      <h2>Try it in a conversation</h2>
      <p>Ask “Which workspaces and apps can I open?” to check the connection. Then ask “Show me the apps in the TrialAgents catalog.” When you ask to install one, your assistant prepares a review that lists the tables the app would create. Nothing is installed until you approve it.</p>
      <h2>Access and troubleshooting</h2>
      <p>If a workspace is missing, check the email you signed in with and whether you accepted its invitation. If you can read records but cannot save changes, check your assistant’s access level on this website, then ask the workspace owner to check your permissions. For an expired sign-in, reconnect the affected assistant using its own URL above. To stop using a connector, disconnect it in that assistant’s connection settings or under Connectors on this website. Your workspace stays available to authorized members.</p>`,
  },
  support: {
    title: 'Platform support',
    description: 'Get help with account connections, workspace access, apps, records, documents, messages or billing.',
    body: `
      <p>For product support, privacy requests or a security concern, email us below. Tell us whether you were using the browser, ChatGPT or Claude, the app, what you were trying to do, and the error message or reference if there was one. Keep passwords, access tokens, patient details and confidential records out of your message.</p>
      <p>If you received a message through Platform that you did not expect, use the report link at the end of it or email us.</p>
      <p>For setup steps or help with sign-in and permissions, see the <a href="/connectors">connector guide</a>.</p>`,
  },
  privacy: {
    title: 'Platform privacy policy',
    description: 'How TrialAgents handles your account, workspace and contact information when you use Platform in a browser, ChatGPT or Claude, and when someone shares a page with you through it.',
    body: `
      <h2>Who handles your information</h2>
      <p>${publisher} operates TrialAgents Platform. Use the email below for privacy requests. Each workspace belongs to an organization, which decides what it records, whom it writes to and what it shares. For that content the organization is responsible and we process it on its behalf. Its owner controls membership and can help with requests concerning the organization’s records.</p>
      <h2>What we process and why</h2>
      <p>We use account names, email addresses, sign-in information, membership and permissions to provide access. We store what members save so the team can work together: apps, tables, records and files, with the text extracted from files so they can be searched and quoted. Activity history records who changed what and when, including changes made through ChatGPT or Claude.</p>
      <p><strong>Contacts.</strong> We store the details of people a team records, such as investors, partners and suppliers: names, organizations, email addresses and other details the team adds. The team decides whom to add and needs a lawful reason to do so. We do not research people to find contact details.</p>
      <p><strong>Pages shared with you.</strong> When someone opens a request or a room shared through Platform, we record when they opened it, which documents they viewed and for how long, what they downloaded, the answers, files and questions they sent, and whether they unsubscribed, so the team can follow up. We do not record individual pages of a document. To confirm an address we may email a six-digit code, stored only as a digest and valid for 15 minutes. A confirmed visitor stays signed in to that page for up to seven days.</p>
      <p><strong>Connected services.</strong> If your team connects an external service, we store its credentials in encrypted form, and the requests made to it with their results.</p>
      <p>To prevent abuse we count visits to shared pages using a digest of the network address, removed after about a day. If you contact support or report a message, we use the information you send to respond. For paid plans, we process customer and subscription identifiers, subscription status and billing events to manage access. Stripe handles payment details during website checkout.</p>
      <h2>Who receives information</h2>
      <p>Members can read what their permissions allow. A person outside the team sees only the app, request or room shared with them and their own answers, files and questions, together with answers the team publishes to all recipients. When you use ChatGPT, OpenAI receives the tool results returned to that conversation. When you use Claude, Anthropic receives them. Those results can include records, document excerpts, scanned files, messages and activity you ask the assistant to read, within your permissions and the limits set for that assistant. Platform processes the inputs the assistant sends to its tools and does not request your full chat history. The assistant provider’s terms and account settings govern its handling of your conversation. Platform itself does not send your workspace content to an AI provider.</p>
      <p>Hosting and authentication providers help run the service. Resend delivers emails, which include the sender name, the recipient, the subject and the message text. External services your team connects receive the data in the requests your team permits.</p>
      <p><strong>Emails.</strong> Emails to people outside the team go to the recipients a member chooses. Your assistant sends an email, reply or update when you ask it to. Batches of emails to recipients of a request or room are reviewed by a person first. Without a further review, Platform sends the codes visitors ask for, notices to team members, and, where a member has turned it on with approved wording, a notice about new documents in a room.</p>
      <p>Keep patient information, passwords, access keys, payment card details and government IDs out of records, files and conversations.</p>
      <h2>How long information is kept</h2>
      <p>Records, files, messages and apps are kept in the workspace until removed. Archiving an item takes it out of normal use and does not erase it. Archived tables and fields can be restored for 90 days and are then deleted, unless an app or another table still uses them. The data needed to undo a merge is also kept for 90 days. Activity history has no automatic expiry in the application and cannot be changed or deleted from it.</p>
      <p>The workspace database, including uploaded files, is hosted by Render in Frankfurt. Render’s rolling point-in-time recovery window is up to seven days. That window applies to provider-managed recovery copies.</p>
      <p>Team invitation links expire after the period chosen by the sender, at most 30 days. A shared link stops working when access is ended. Link expiry ends the ability to use the link and does not itself erase its email or audit history. Disconnecting an assistant ends its connection and preserves saved workspace data. To delete a workspace, your account or particular records for good, email us.</p>
      <h2>Your choices and rights</h2>
      <p>You can edit or archive records and files, limit or disconnect an assistant, remove members, or ask for access, correction, erasure, restriction, objection or a portable copy of your personal data, as applicable. If a team recorded your details or wrote to you through Platform, ask that organization, or email us with the subject “Remove my details” and the name and email address concerned. We pass the request to the organization or act on it where the law requires us to. You may also lodge a complaint with your data protection authority, including the <a href="https://www.datenschutz-berlin.de/buergerinnen-und-buerger/beschwerde/">Berlin data protection authority</a>.</p>`,
  },
  terms: {
    title: 'Platform terms of service',
    description: 'These terms cover use of TrialAgents Platform in a browser and through its ChatGPT and Claude connectors.',
    body: `
      <p>TrialAgents Platform is operated by ${publisher}, ${address}. By using Platform you agree to these terms. If you act for an organization, you must have authority to do so.</p>
      <p>Use Platform for lawful professional work with material you have the right to process and share, including the contacts you add, the files you upload and the emails you send. Do not add patient information. Protect your credentials and respect workspace permissions. You retain rights to your submitted material and to the content of the apps you build. TrialAgents retains rights to its software and catalog apps.</p>
      <p>Review records, summaries, forecasts and app code produced with an assistant before relying on them. They can be incomplete or wrong, and they are not medical, legal, financial or regulatory advice. What you approve, publish, share or send remains your decision, and emails cannot be recalled once sent. You are responsible for the external services you connect and for the terms you have with them.</p>
      <p>The Free plan limits apps, members, file storage and emails to people outside your organization. Paid plans raise these limits. Owners manage the subscription in Settings on this website. The website checkout and any separate purchase agreement govern purchases made there.</p>
      <p>We aim to provide reliable access. Service availability and generated results vary. Your mandatory legal rights and any separate written agreement continue to apply.</p>`,
  },
} as const

// The style of the other products' information pages.
const style = `
  :root{--paper:#111315;--heading:#f2f2f2;--copy:#dedbd4;--accent:#3fae6f;--link:#69d296;--link-hover:#a2e6bf;--divider:rgb(255 255 255 / 11%)}
  *{box-sizing:border-box}body{margin:0;background:var(--paper)}
  main{min-height:100vh;padding:44px 20px 80px;color:var(--copy);font:17px/1.75 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
  article{max-width:768px;margin-inline:auto;overflow-wrap:anywhere}
  .publisher{margin:0 0 18px;color:var(--accent);font-size:12px;font-weight:650;line-height:1.4;letter-spacing:.09em;text-transform:uppercase}
  h1{margin:0 0 24px;color:var(--heading);font-size:clamp(38px,7vw,54px);font-weight:650;line-height:1.08;letter-spacing:-.04em;text-wrap:balance}
  h2{margin:36px 0 12px;color:var(--heading);font-size:clamp(23px,4vw,30px);line-height:1.25;letter-spacing:-.025em}
  p{margin:0 0 22px}code{font-size:.94em}
  a{color:var(--link);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}a:hover,a:focus-visible{color:var(--link-hover)}
  a:focus-visible{outline:2px solid var(--accent);outline-offset:4px;border-radius:2px}
  nav{display:flex;flex-wrap:wrap;gap:12px 24px;margin-top:36px;padding-top:24px;border-top:1px solid var(--divider);font-size:15px}
  @media(max-width:640px){main{padding:28px 16px 56px;font-size:16px;line-height:1.72}}
  @media print{:root{--paper:white;--heading:#111315;--copy:#25282a;--accent:#275b3c;--link:#275b3c}main{min-height:auto;padding:0}nav{display:none}}`

export function platformInformation(section: string): { html: string } | null {
  if (!Object.hasOwn(pages, section)) return null
  const { title, description, body } = pages[section as keyof typeof pages]
  const url = base + section
  const links = Object.entries(pages).filter(([id]) => id !== section).map(([id, page]) => `<a href="/${id}">${page.title}</a>`).join('\n          ')
  const dated = section === 'privacy' || section === 'terms' ? `<p><small>Updated <time datetime="${updated.date}">${updated.label}</time></small></p>` : ''
  return { html: `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
    <meta name="description" content="${description}"><link rel="canonical" href="${url}">
    <meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${url}">
    <meta property="og:site_name" content="TrialAgents Platform"><meta property="og:type" content="website"><meta name="twitter:card" content="summary">
    <style>${style}</style></head>
    <body><main><article aria-labelledby="information-title">
      <header><p class="publisher">TrialAgents Platform · ${publisher}</p><h1 id="information-title">${title}</h1></header>
      <p>${description}</p>${dated}${body}
      <p><a href="mailto:${email}">${email}</a></p>
      <nav aria-label="Platform information">
          ${links}
          <a href="/">Open TrialAgents app</a>
      </nav></article></main></body></html>` }
}
