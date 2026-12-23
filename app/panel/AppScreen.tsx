import { useCallback, useEffect, useState } from 'react'
import { EmbeddedAppNavigation } from '../../src/embed/AppNavigation.js'
import { Standard } from '../web/Standard.js'
import { Compat } from '../web/Compat.js'
import { hostName, openLink, origin, request, useLoad, websiteUrl, type Json, type View } from './client.js'
import { Back, Loading, Problem } from './parts.js'

declare const COMPRESSED_FRAME: string
async function documentForFrame() {
  const bytes = Uint8Array.from(atob(COMPRESSED_FRAME), (x) => x.charCodeAt(0))
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
}
// Catalog apps tell the reader to ask one of the assistants. Here that is this one. Only the
// app's own wording is touched, never its records.
const forThisHost = (app: Json) =>
  typeof app.content === 'string' ? { ...app, content: app.content.replace(/\b(?:Claude|ChatGPT) (?:or|and) (?:Claude|ChatGPT)\b/g, hostName) } : app

export function AppScreen({ v, go }: { v: View; go: (v: Json) => void }) {
  const w = v.workspace!
  const [frame, setFrame] = useState(''),
    [archiving, setArchiving] = useState<any>()
  const { data: app, error, reload } = useLoad(() => request(w, 'open_panel_app', { appId: v.appId, ...(v.draft && { draft: v.draft }) }).then(forThisHost), [w, v.appId, v.draft])
  const sdk = useCallback(
    async (method: string, ...args: any[]) =>
      (await request(w, 'native_call', { appId: v.appId, versionId: app!.versionId, method, args })).value,
    [w, v.appId, app],
  )
  const host = useCallback(async () => {
    throw Error('Use the website for this action.')
  }, [])
  useEffect(() => {
    if (app?.manifest?.runtime === 'compat-v2') void documentForFrame().then(setFrame)
  }, [app])
  const url = websiteUrl(v)
  async function archive() {
    try {
      const p = await request(w, 'prepare_workspace_change', {
        operation: { kind: 'archive_component', componentId: v.appId, expectedVersion: app!.version, archived: true },
      })
      go({ screen: 'reviews', previewId: p.id })
    } catch (e) {
      setArchiving(e)
    }
  }
  if (error) return <Problem error={error} retry={reload} />
  if (!app) return <Loading />
  return (
    <section>
      <Back go={() => go({ screen: 'apps' })}>Apps</Back>
      <h1>{app.name}</h1>
      <Problem error={archiving} />
      {app.websiteOnly ? (
        <>
          <p>This app opens on the website</p>
          <p className="quiet">{v.draft ? 'It is a private draft with custom code. Test it there before you publish it.' : 'It runs custom code, which stays out of the conversation.'}</p>
          <button className="primary" onClick={() => openLink(url)}>
            Open app on website
          </button>
        </>
      ) : (
        <EmbeddedAppNavigation
          appId={v.appId}
          workspaceId={w}
          source="component"
          route={{ path: v.page ? '/' + v.page : '/', ...(v.recordId && { recordId: v.recordId }) }}
          origin={origin}
          openLink={openLink}
        >
          {app.manifest.runtime === 'standard' ? <Standard content={app.content} sdk={sdk} /> : frame ? <Compat app={app} sdk={sdk} host={host} frameDocument={frame} /> : <Loading />}
        </EmbeddedAppNavigation>
      )}
      {app.appRole === 'owner' && !v.draft && (
        <details className="quiet-details">
          <summary>App settings</summary>
          <p>Archiving takes the app off every list. Its tables, records and history stay.</p>
          <button onClick={archive}>Archive app</button>
        </details>
      )}
    </section>
  )
}
