// Each request gets a fresh stateless MCP server. Only immutable panel assets are cached.
import { createHash } from 'node:crypto'
import { Server, createMcpHandler } from '@modelcontextprotocol/server'
import { tools, invoke, instructions } from './tools.mjs'
export const version = '0.4.0'
const origin = 'https://platform.trialagents.com'
const mime = 'text/html;profile=mcp-app'
export const claudeDomain = (audience) =>
  createHash('sha256').update(audience).digest('hex').slice(0, 32) + '.claudemcpcontent.com'
export const assistantFor = (audience) => (new URL(audience).pathname === '/platform/chatgpt' ? 'ChatGPT' : 'Claude')
export const metadataPath = (audience) => '/.well-known/oauth-protected-resource' + new URL(audience).pathname
const claudeMeta = (audience) => ({
  ui: {
    domain: claudeDomain(audience),
    csp: { connectDomains: [], resourceDomains: [] },
    preferredDisplayMode: 'fullscreen',
  },
})
export const chatgptMeta = {
  ui: { domain: origin, csp: { connectDomains: [], resourceDomains: [] } },
  'openai/widgetDomain': origin,
  'openai/widgetCSP': {
    connect_domains: [],
    resource_domains: [],
    redirect_domains: [origin, 'https://intel.trialagents.com'],
  },
  'openai/ui': { preferredDisplayMode: 'fullscreen', availableDisplayModes: ['fullscreen'] },
}

export function protectedResource(
  issuer = 'https://intel.trialagents.com/oauth/intel',
  audience = 'https://mcp.trialagents.com/platform/claude',
) {
  return Response.json(
    {
      resource: audience,
      authorization_servers: [issuer],
      scopes_supported: ['mcp:tools'],
      bearer_methods_supported: ['header'],
      resource_documentation: origin + '/connectors',
      resource_policy_uri: origin + '/privacy',
      resource_tos_uri: origin + '/terms',
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

export function platformHttp({ host, audience, authorize, run, readWidget }) {
  if (!['chatgpt', 'claude'].includes(host) || new URL(audience).pathname !== '/platform/' + host)
    throw Error('Incorrect Platform audience')
  const meta = host === 'chatgpt' ? chatgptMeta : claudeMeta(audience)
  let panel
  const current = () =>
    (panel ??= Promise.resolve()
      .then(readWidget)
      .then((html) => {
        const digest = createHash('sha256').update(html).digest('hex').slice(0, 12)
        return {
          html,
          resource: {
            uri: 'ui://trialagents-platform/' + host + '-workspace-' + digest + '.html',
            name: 'TrialAgents Platform',
            mimeType: mime,
            _meta: meta,
          },
        }
      })
      .catch((e) => {
        panel = undefined
        throw e
      }))
  return async (request) => {
    if (new URL(request.url).pathname !== new URL(audience).pathname) return new Response(null, { status: 404 })
    const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    let user
    try {
      if (token) user = await authorize(token, audience)
    } catch {
      return Response.json({ error: 'Authorization temporarily unavailable' }, { status: 503 })
    }
    if (!user)
      return Response.json(
        { error: 'Connect TrialAgents Platform' },
        {
          status: 401,
          headers: {
            'WWW-Authenticate':
              'Bearer resource_metadata="' + new URL(metadataPath(audience), audience).href + '", scope="mcp:tools"',
            'Cache-Control': 'no-store',
          },
        },
      )
    const handler = createMcpHandler(
      () => {
        const server = new Server(
          { name: 'TrialAgents Platform', version },
          { capabilities: { tools: {}, resources: {} }, instructions: instructions(host) },
        )
        server.setRequestHandler('tools/list', async () => ({ tools: tools(host, (await current()).resource.uri) }))
        server.setRequestHandler('tools/call', async ({ params }) =>
          invoke(
            host,
            params.name,
            params.arguments ?? {},
            (r, panel = false) =>
              run(
                {
                  userId: user.id,
                  email: user.email,
                  firstName: user.firstName ?? '',
                  lastName: user.lastName ?? '',
                  principal: host,
                  channel: (panel ? 'panel-' : 'conversation-') + host,
                },
                r,
              ),
            origin,
          ),
        )
        server.setRequestHandler('resources/list', async () => ({ resources: [(await current()).resource] }))
        server.setRequestHandler('resources/read', async ({ params }) => {
          const { html, resource } = await current()
          if (params.uri !== resource.uri) throw Error('Unknown Platform resource')
          return { contents: [{ uri: resource.uri, mimeType: mime, text: html, _meta: meta }] }
        })
        return server
      },
      { legacy: 'stateless', maxRequestBodySize: 32000000 },
    )
    const response = await handler.fetch(request)
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  }
}
