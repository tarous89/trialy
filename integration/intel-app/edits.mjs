// Edits to Intel's own files for the TrialAgents Platform (TECHNICAL_SCOPE.md section 4).
// Each edit names a file, an anchor that must be present exactly once, and the text put
// before or after it. An edit already made is skipped; a missing anchor stops the script
// before anything is written, so the Intel tree is changed completely or not at all.
// The list is repeated in INTEL-EDITS.md.
//
//   node integration/intel-app/edits.mjs /path/to/intel_agent_app [--check]
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const oauthEdits = [
  {
    "file": "app/lib/oauth-config.ts",
    "why": "Platform OAuth audiences",
    "anchor": "export function fundraiseResource",
    "replace": "export function platformResource(chatgpt=false){\n return oauthResource().replace(/\\/mcp$/, '')+(chatgpt?'/platform/chatgpt':'/platform/claude');\n}\n\nexport function fundraiseResource",
    "marker": "export function platformResource"
  },
  {
    "file": "app/lib/oauth-validation.ts",
    "why": "Platform OAuth audiences",
    "anchor": "feasibilityResource, fundraiseResource",
    "replace": "feasibilityResource, platformResource,fundraiseResource",
    "marker": "feasibilityResource, platformResource,fundraiseResource"
  },
  {
    "file": "app/lib/oauth-validation.ts",
    "why": "Platform OAuth audiences",
    "anchor": "...(process.env.FEASIBILITY_ENABLED",
    "replace": "...(process.env.PLATFORM_ENABLED!=='false'?[platformResource(),platformResource(true)]:[]),\n      ...(process.env.FEASIBILITY_ENABLED",
    "marker": "[platformResource(),platformResource(true)]"
  },
  {
    "file": "app/lib/oauth-account-lock.ts",
    "why": "Platform OAuth audiences",
    "anchor": "feasibilityResource,fundraiseResource",
    "replace": "feasibilityResource,platformResource,fundraiseResource",
    "marker": "feasibilityResource,platformResource,fundraiseResource"
  },
  {
    "file": "app/lib/oauth-account-lock.ts",
    "why": "Platform OAuth audiences",
    "anchor": "||(process.env.FEASIBILITY_ENABLED",
    "replace": "||(process.env.PLATFORM_ENABLED!=='false'&&(resource===platformResource()||resource===platformResource(true)))||(process.env.FEASIBILITY_ENABLED",
    "marker": "resource===platformResource()"
  },
  {
    "file": "app/api/account/claude/route.ts",
    "why": "Platform OAuth audiences",
    "anchor": "feasibilityResource,fundraiseResource",
    "replace": "feasibilityResource,platformResource,fundraiseResource",
    "marker": "feasibilityResource,platformResource,fundraiseResource"
  },
  {
    "file": "app/api/account/claude/route.ts",
    "why": "Platform OAuth audiences",
    "anchor": "product==='fundraise'?",
    "replace": "product==='platform'?platformResource():product==='fundraise'?",
    "marker": "product==='platform'?platformResource():product==='fundraise'?"
  },
  {
    "file": "app/api/account/chatgpt/route.ts",
    "why": "Platform OAuth audiences",
    "anchor": "feasibilityResource,fundraiseResource",
    "replace": "feasibilityResource,platformResource,fundraiseResource",
    "marker": "feasibilityResource,platformResource,fundraiseResource"
  },
  {
    "file": "app/api/account/chatgpt/route.ts",
    "why": "Platform OAuth audiences",
    "anchor": "product==='fundraise'?",
    "replace": "product==='platform'?platformResource(true):product==='fundraise'?",
    "marker": "product==='platform'?platformResource(true):product==='fundraise'?"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "import { feasibilityResource }",
    "replace": "import { platformResource } from \"@/app/lib/platform-resource\";\nimport { feasibilityResource }",
    "marker": "import { platformResource }"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "  const isFeasibility=",
    "replace": "  const isPlatform=[platformResource(),platformResource(true)].includes(parameters.resource);\n  const isFeasibility=",
    "marker": "const isPlatform="
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "parameters.resource===feasibilityResource()",
    "replace": "parameters.resource===platformResource()||parameters.resource===feasibilityResource()",
    "marker": "parameters.resource===platformResource()||parameters.resource===feasibilityResource()"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "    ? await hasClaudeConnection(user.id,true,parameters.clientId,isPipeline||isCtis||isOutsource||isFeasibility||isFundraise?parameters.resource:undefined)",
    "replace": "    ? await hasClaudeConnection(user.id,true,parameters.clientId,isPipeline||isCtis||isOutsource||isFeasibility||isPlatform||isFundraise?parameters.resource:undefined)",
    "marker": "    ? await hasClaudeConnection(user.id,true,parameters.clientId,isPipeline||isCtis||isOutsource||isFeasibility||isPlatform||isFundraise?parameters.resource:undefined)"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "    : await hasChatGPTConnection(user.id,true,parameters.clientId,isPipeline||isCtis||isOutsource||isFeasibility||isFundraise?parameters.resource:undefined);",
    "replace": "    : await hasChatGPTConnection(user.id,true,parameters.clientId,isPipeline||isCtis||isOutsource||isFeasibility||isPlatform||isFundraise?parameters.resource:undefined);",
    "marker": "    : await hasChatGPTConnection(user.id,true,parameters.clientId,isPipeline||isCtis||isOutsource||isFeasibility||isPlatform||isFundraise?parameters.resource:undefined);"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "isFeasibility,isFundraise);",
    "replace": "isFeasibility,isFundraise,isPlatform);",
    "marker": "isFeasibility,isFundraise,isPlatform);"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "isFeasibility=false,isFundraise=false)",
    "replace": "isFeasibility=false,isFundraise=false,isPlatform=false)",
    "marker": "isFeasibility=false,isFundraise=false,isPlatform=false)"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "isFundraise?fundraiseWording(content):content",
    "replace": "isFundraise?fundraiseWording(content):isPlatform?platformWording(content):content",
    "marker": "isFundraise?fundraiseWording(content):isPlatform?platformWording(content):content"
  },
  {
    "file": "app/oauth/authorize/route.ts",
    "why": "Platform OAuth consent",
    "anchor": "const FEASIBILITY_WORDING",
    "replace": "function platformWording(content:string){return content\n .replace('Save your search results, projects and custom views for later use in TrialAgents.', 'Read and edit permitted workspace records, build apps, work with documents and call connectors within your assistant limits. Requested emails, invitations and updates can be sent without another confirmation. You approve publication and other reviewed changes.')\n .replace('access and save research in this account','work in your TrialAgents Platform workspaces within your permissions')}\nconst FEASIBILITY_WORDING",
    "marker": "function platformWording"
  }
]

export const EDITS = [
  ...oauthEdits,
  {
    file: 'package.json', why: 'install both locked Platform packages on the build host',
    marker: 'npm ci --prefix app/lib/platform/server',
    anchor: 'npm ci && bash scripts/build-max-worker.sh',
    replace: 'npm ci && npm ci --prefix app/lib/platform/server --omit=dev --no-audit --no-fund && npm ci --prefix app/lib/platform/vendor --omit=dev --no-audit --no-fund && bash scripts/build-max-worker.sh',
  },
  {
    file: 'scripts/service-workers.mjs', why: 'run delivery after the CTIS catalog is ready',
    marker: "deferred.push('platform-worker.mjs')",
    anchor: "if(process.env.FUNDRAISE_ENABLED!=='false')deferred.push('fundraise-worker.mjs')",
    after: "\nif(process.env.PLATFORM_ENABLED!=='false')deferred.push('platform-worker.mjs')",
  },
  {
    file: 'scripts/service-workers.mjs', why: 'avoid starting sibling loops while CTIS imports its catalog on the shared host',
    marker: 'const platformCatalogStart=',
    anchor: 'let released=false',
    before: `// On the shared Platform host, keep the short-lived catalog import separate
// from the other worker heaps. The existing two-minute fallback still applies.
const platformCatalogStart=process.env.PLATFORM_ENABLED!=='false'&&loops.includes('ctis-worker.mjs')
if(platformCatalogStart){
  for(const file of ['pipeline-worker.mjs','outsource-worker.mjs']){
    const index=loops.indexOf(file)
    if(index>=0)deferred.push(...loops.splice(index,1))
  }
}
`,
  },
  {
    file: 'scripts/start-render.mjs', why: 'start the supervisor when only Platform is enabled',
    marker: "||process.env.PLATFORM_ENABLED!=='false'",
    anchor: "||process.env.FUNDRAISE_ENABLED!=='false'){",
    replace: "||process.env.FUNDRAISE_ENABLED!=='false'||process.env.PLATFORM_ENABLED!=='false'){",
  },
  {
    file: 'proxy.ts', why: 'host routing: the single-page app and its page routes on platform.trialagents.com',
    marker: '"/platform-app"',
    anchor: '  // TrialAgents CTIS: only "/" is the app',
    before: `  // TrialAgents Platform: "/" and the page routes of its single-page app; other paths are the shared site's (that is
  // how /auth works there) or the Platform's own API under /api/platform.
  if(hostname==="platform.trialagents.com" && (pathname==="/"||/^\\/(apps\\/[\\w./-]{1,200}|shared-app|join-app|join|shared|collect|exchange|report-abuse)\\/?$/.test(pathname))){
    const url=request.nextUrl.clone();url.pathname="/platform-app";return NextResponse.rewrite(url);
  }

`,
  },
  {
    file: 'app/auth/page.tsx', why: 'sign-in returns to the Platform page the visitor came from (5.2)',
    marker: 'platformReturn',
    anchor: '    const destination = oauthReturnPath(',
    before: `    // TrialAgents Platform returns to "/" with its own parameters or to one of its page routes.
    const platformBack = new URLSearchParams(window.location.search).get("return") ?? "/";
    const platformReturn = window.location.hostname==="platform.trialagents.com" ? (/^\\/(?:apps\\/[\\w./-]{1,200}|shared-app|join-app|join|shared|collect|exchange|report-abuse)?(?:\\?[\\w=&%.-]*)?$/.test(platformBack) ? platformBack : "/") : null;
`,
  },
  {
    file: 'app/auth/page.tsx', why: 'the destination after sign-in includes the Platform return',
    marker: '?? platformReturn ??',
    anchor: '?? outsourceReturn ?? feasibilityReturn ?? fundraiseReturn ??',
    replace: '?? outsourceReturn ?? feasibilityReturn ?? fundraiseReturn ?? platformReturn ??',
  },
  {
    file: 'app/lib/email.ts', why: 'the product named in account emails for sign-ups on the Platform host',
    marker: '"platform.trialagents.com": "platform"',
    anchor: '  "fundraise.trialagents.com": "fundraise",\n};',
    replace: '  "fundraise.trialagents.com": "fundraise",\n  "platform.trialagents.com": "platform",\n};',
  },
  {
    file: 'app/lib/email.ts', why: 'the sign-up app type knows the Platform',
    marker: '| "fundraise" | "platform";',
    anchor: 'export type SignupApp = "intel" | "site" | "ctis" | "pipeline" | "outsource" | "feasibility" | "fundraise";',
    replace: 'export type SignupApp = "intel" | "site" | "ctis" | "pipeline" | "outsource" | "feasibility" | "fundraise" | "platform";',
  },
  {
    file: 'app/lib/email.ts', why: 'the product label',
    marker: 'platform: "TrialAgents Platform"',
    anchor: '  fundraise: "TrialAgents Fundraise",\n};',
    replace: '  fundraise: "TrialAgents Fundraise",\n  platform: "TrialAgents Platform",\n};',
  },
  {
    file: 'app/api/stripe/webhook/route.ts', why: 'subscription events of a Platform organization (5.4)',
    marker: 'platformWebhook',
    anchor: '    if (await publicationWebhook(event))',
    before: `    {
      const object=event.data?.object as {metadata?:Record<string,string>;subscription_details?:{metadata?:Record<string,string>}}|undefined;
      if(process.env.PLATFORM_ENABLED!=="false" && (object?.metadata?.platform_organization||object?.subscription_details?.metadata?.platform_organization)){
        const {platformWebhook}=await import("@/app/lib/platform/adapter");
        if(await platformWebhook(event))return NextResponse.json({received:true});
      }
    }
`,
  },
]

const count = (text, part) => text.split(part).length - 1

export async function applyEdits(root, { check = false } = {}) {
  const files = new Map()
  const done = []
  for (const edit of EDITS) {
    const file = path.join(root, edit.file)
    if (!files.has(file)) files.set(file, await readFile(file, 'utf8'))
    const text = files.get(file)
    if (text.includes(edit.marker)) { done.push({ ...edit, state: 'present' }); continue }
    if (count(text, edit.anchor) !== 1) throw new Error(`${edit.file}: the anchor for "${edit.why}" is ${count(text, edit.anchor) ? 'not unique' : 'missing'}; Intel moved on, update integration/intel-app/edits.mjs`)
    files.set(file, text.replace(edit.anchor, () => edit.replace ?? (edit.before ? edit.before + edit.anchor : edit.anchor + edit.after)))
    done.push({ ...edit, state: 'applied' })
  }
  if (!check) for (const [file, text] of files) await writeFile(file, text)
  return done
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.argv[2]
  if (!root) { console.error('usage: node integration/intel-app/edits.mjs /path/to/intel_agent_app [--check]'); process.exit(2) }
  const done = await applyEdits(path.resolve(root), { check: process.argv.includes('--check') })
  for (const edit of done) console.log(`${edit.state.padEnd(8)} ${edit.file}: ${edit.why}`)
}
