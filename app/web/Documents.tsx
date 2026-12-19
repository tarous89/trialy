import { useEffect, useRef, useState } from 'react'
import type { SDK } from './Compat.js'
type Doc = Record<string, any>
type Props = {
  sdk: SDK
  workspaceId: string
  appId: string
  versionId: string
  csrf: string
  writable: boolean
  close: (doc?: Doc) => void
}

export function Documents({ sdk, workspaceId, appId, versionId, csrf, writable, close }: Props) {
  const [results, setResults] = useState<Doc[]>([]),
    [query, setQuery] = useState(''),
    [error, setError] = useState('')
  const [file, setFile] = useState<File>(),
    [ai, setAi] = useState(false),
    [progress, setProgress] = useState<number>()
  // A slow initial list or previous search must not replace a later answer.
  const latest = useRef(0)
  async function find(value: string) {
    const sequence = ++latest.current
    setError('')
    try {
      const answer = await sdk(value ? 'documents.search' : 'documents.list', { query: value })
      if (sequence === latest.current) setResults(answer.documents)
    } catch (e: any) {
      if (sequence === latest.current) setError(e.message)
    }
  }
  useEffect(() => {
    void find('')
  }, [sdk])
  async function upload() {
    if (!file || progress !== undefined) return
    setError('')
    setProgress(0)
    let id: string | undefined
    try {
      const { uploadId, partSize } = await sdk('documents.begin', {
        name: file.name,
        size: file.size,
        mime: file.type || 'text/plain',
        aiReadable: ai,
      })
      id = uploadId
      for (let offset = 0; offset < file.size; offset += partSize) {
        const params = new URLSearchParams({ workspaceId, appId, versionId, uploadId, offset: String(offset) })
        const response = await fetch('/api/platform/upload?' + params, {
          method: 'POST',
          headers: { 'X-CSRF-Token': csrf },
          body: file.slice(offset, offset + partSize),
        })
        if (!response.ok) throw Error('The upload stopped. Please retry.')
        setProgress(Math.min(100, Math.floor(((offset + partSize) * 100) / file.size)))
      }
      const result = await sdk('documents.finish', { uploadId })
      close(result)
    } catch (e: any) {
      if (id) await sdk('documents.abort', { uploadId: id }).catch(() => {})
      setError(e.message)
    } finally {
      setProgress(undefined)
    }
  }
  return (
    <section role="dialog" aria-label="App documents" className="app-documents">
      <h2>Documents</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void find(query.trim())
        }}
      >
        <input
          type="search"
          aria-label="Search document text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button>Search</button>
      </form>
      {error && <p role="alert">{error}</p>}
      <ul>
        {results.map((d) => (
          <li key={d.versionId + ':' + (d.page ?? 0)}>
            <a href={'/api/platform/file/document/' + d.versionId + '?workspaceId=' + workspaceId}>{d.name}</a>
            {' · '}
            {d.extraction === 'no_text'
              ? 'No readable text'
              : d.extraction === 'assistant'
                ? 'Recognised by ' + (d.recognizedBy === 'claude' ? 'Claude' : 'ChatGPT')
                : d.extraction}
            {d.snippet && <p>{String(d.snippet).replace(/<\/?b>/g, '')}</p>}
          </li>
        ))}
      </ul>
      {writable && (
        <fieldset disabled={progress !== undefined}>
          <legend>Upload a document up to 25 MiB</legend>
          <input type="file" aria-label="Choose document" onChange={(e) => setFile(e.target.files?.[0])} />
          <label>
            <input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} /> Allow assistants to read
            this version
          </label>
          <button disabled={!file} onClick={upload}>
            Upload
          </button>
          {progress !== undefined && <progress value={progress} max={100} />}
        </fieldset>
      )}
      <button disabled={progress !== undefined} onClick={() => close()}>
        Close
      </button>
    </section>
  )
}
