import { useState } from 'react'
import { openLink, request, useLoad, websiteUrl, type Json, type View } from './client.js'
import { Back, Empty, Loading, Problem, reader, Tag, when } from './parts.js'

const STATUS: Record<string, string> = { ready: 'Readable text', no_text: 'No readable text', pending: 'Being read', failed: 'Could not be read' }
const status = (d: Json) => (d.extraction === 'assistant' ? 'Read from a scan by ' + reader(d.recognizedBy) : (STATUS[d.extraction] ?? d.extraction))

export function Documents({ v, go }: { v: View; go: (v: Json) => void }) {
  return v.versionId ? <Document key={v.versionId} v={v} go={go} /> : <Library v={v} go={go} />
}

function Library({ v, go }: { v: View; go: (v: Json) => void }) {
  const w = v.workspace!,
    query: string = v.query ?? ''
  const [text, setText] = useState(query)
  const { data, error, reload } = useLoad(() => request(w, 'documents', query ? { action: 'search', query } : { action: 'list' }), [w, query])
  const found: Json[] = data ? (query ? data.results : data.documents) : []
  return (
    <section>
      <h1>Documents</h1>
      <p className="quiet">Only documents that assistants may read. Upload and manage files in their app on the website.</p>
      <form
        className="bar"
        onSubmit={(e) => {
          e.preventDefault()
          go({ screen: 'documents', query: text.trim() })
        }}
      >
        <input type="search" aria-label="Search document text" placeholder="Search document text" value={text} onChange={(e) => setText(e.target.value)} />
        <button>Search</button>
      </form>
      <Problem error={error} retry={reload} />
      {!data && !error && <Loading />}
      {found.map((d) => (
        <button
          className="row"
          key={d.versionId + ':' + (d.page ?? '')}
          onClick={() => go({ screen: 'documents', versionId: d.versionId, name: d.name, page: d.page, from: query })}
        >
          <span>
            <b>{d.name}</b>
            {d.page && <small>Page {d.page}</small>}
            {d.snippet && <span className="snippet">{snippet(d.snippet)}</span>}
            <small>
              {status(d)} · added {when(d.createdAt)}
            </small>
          </span>
        </button>
      ))}
      {data && !found.length && <Empty>{query ? 'No page contains these words.' : 'No documents to show.'}</Empty>}
    </section>
  )
}
// The server marks matches with <b>. Everything else in the text is shown as it is.
const snippet = (text: string) => text.split(/<b>(.*?)<\/b>/).map((part, n) => (n % 2 ? <mark key={n}>{part}</mark> : part))

function Document({ v, go }: { v: View; go: (v: Json) => void }) {
  const w = v.workspace!
  const [offset, setOffset] = useState(Math.max(0, (v.page ?? 1) - 1)),
    [quote, setQuote] = useState(''),
    [checked, setChecked] = useState<Json>(),
    [problem, setProblem] = useState<any>()
  // Two pages at a time: opening a match never loads the whole document.
  const { data, error, reload } = useLoad(() => request(w, 'documents', { action: 'text', versionId: v.versionId, offset }), [w, v.versionId, offset])
  const url = websiteUrl(v)
  const unreadable = error?.code === 'text_unavailable'
  async function check(e: React.FormEvent) {
    e.preventDefault()
    setProblem(undefined)
    setChecked(undefined)
    try {
      setChecked(await request(w, 'documents', { action: 'quote', versionId: v.versionId, quote: quote.trim() }))
    } catch (e) {
      setProblem(e)
    }
  }
  return (
    <section>
      <Back go={() => go({ screen: 'documents', query: v.from })}>Documents</Back>
      <h1>{v.name ?? 'Document'}</h1>
      <div className="actions">
        <button onClick={() => openLink(url)}>Open original on website</button>
      </div>
      {unreadable ? <Empty>This file has no readable text. Open the original to read it.</Empty> : <Problem error={error} retry={reload} />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <p>
            <Tag>{data.source === 'assistant' || data.extraction === 'assistant' ? 'Read from a scan. Check it against the original.' : 'Text of the file'}</Tag>
          </p>
          {data.pages.map((p: Json) => (
            <article key={p.page}>
              <small>Page {p.page}</small>
              <p className="text">{p.text}</p>
            </article>
          ))}
          {!data.pages.length && <Empty>No more pages.</Empty>}
          <div className="pages">
            {offset > 0 && <button onClick={() => setOffset(Math.max(0, offset - 2))}>Previous pages</button>}
            {data.pages.length === 2 && <button onClick={() => setOffset(offset + 2)}>Next pages</button>}
          </div>
          <form onSubmit={check}>
            <h2>Check a quotation</h2>
            <div className="bar">
              <input aria-label="Exact quotation" placeholder="Paste the exact words" value={quote} onChange={(e) => setQuote(e.target.value)} />
              <button disabled={!quote.trim()}>Check</button>
            </div>
            <Problem error={problem} />
            {checked && (
              <p role="status" className="notice">
                {checked.matched ? 'Found on page ' + checked.page + '.' : 'These exact words are not in this version.'}
                {checked.matched && checked.source === 'assistant' && ' This page was read from a scan, so check the original.'}
              </p>
            )}
          </form>
        </>
      )}
    </section>
  )
}
