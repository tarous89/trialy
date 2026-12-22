import { useState } from 'react'
import { hostName, openLink, request, useLoad, websiteUrl, type Json, type View } from './client.js'
import { Back, Empty, Loading, Problem, Tag } from './parts.js'

type Go = (v: Json) => void
const SIZE = 25
const EDITABLE = ['text', 'number', 'money', 'date', 'boolean', 'select']
const shown = (value: any, names: Json = {}): string =>
  value == null || value === '' ? '—' : Array.isArray(value) ? value.map((x) => shown(x, names)).join(', ') : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : typeof value === 'object' ? JSON.stringify(value) : (names[value] ?? String(value))

export function Database({ v, go }: { v: View; go: Go }) {
  const w = v.workspace!
  const { data, error, reload } = useLoad(() => request(w, 'describe_schema'), [w])
  if (error) return <Problem error={error} retry={reload} />
  if (!data) return <Loading />
  const table = data.tables.find((t: Json) => t.id === v.tableId)
  if (table) return <Table key={table.id} v={v} go={go} table={table} tables={data.tables} />
  return (
    <section>
      <h1>Database</h1>
      <p className="quiet">Every table you can use. Apps in this workspace share them.</p>
      {v.tableId && <Problem error={{ message: 'This table is not available to you.' }} />}
      {data.tables.map((t: Json) => (
        <button className="row" key={t.id} onClick={() => go({ screen: 'database', tableId: t.id })}>
          <span>
            <b>{t.label}</b>
            <small>{usedBy(t) || 'Not used by an app'}</small>
          </span>
          <small className="inline">{t.columns.length} fields</small>
        </button>
      ))}
      {!data.tables.length && <Empty>No tables yet. Installing an app creates the tables it needs.</Empty>}
    </section>
  )
}
const usedBy = (t: Json) => [...new Set(t.bindings.map((b: Json) => b.name))].join(', ')

// The names of linked rows, read from the first text field of each linked table.
async function linkNames(w: string, tables: Json[], columns: Json[], rows: Json[]): Promise<Json> {
  const out: Json = {}
  await Promise.all(
    columns
      .filter((c) => c.link)
      .map(async (c) => {
        const target = tables.find((t) => t.id === (c.link))
        const title = target?.columns.find((x: Json) => x.kind === 'text')?.key
        const ids = [...new Set(rows.flatMap((r) => r.data[c.key] ?? []))].slice(0, 100)
        if (!title || !ids.length) return
        const found = await request(w, 'query_records', { table: target!.id, ids, select: [title], limit: 100 }).catch(() => ({ rows: [] }))
        for (const r of found.rows) if (r.data[title]) out[r.id] = r.data[title]
      }),
  )
  return out
}

function Table({ v, go, table, tables }: { v: View; go: Go; table: Json; tables: Json[] }) {
  const w = v.workspace!
  const [search, setSearch] = useState(''),
    [query, setQuery] = useState<Json>({ offset: 0 }),
    [field, setField] = useState(''),
    [value, setValue] = useState('')
  const [editing, setEditing] = useState<Json>(),
    [saved, setSaved] = useState(''),
    [duplicates, setDuplicates] = useState(false)
  const columns: Json[] = table.columns,
    fields = columns.filter((c) => EDITABLE.includes(c.kind) && c.writable && !c.derivation)
  const { data, error, reload } = useLoad<Json>(async () => {
    const page = await request(w, 'query_records', { table: table.id, count: true, limit: SIZE, ...query })
    return { ...page, names: await linkNames(w, tables, columns, page.rows) }
  }, [w, table.id, JSON.stringify(query)])
  const apply = (e: React.FormEvent) => {
    e.preventDefault()
    const c = columns.find((x) => x.key === field)
    const typed = c && ['number', 'money'].includes(c.kind) ? Number(value) : c?.kind === 'boolean' ? value === 'true' : value
    setQuery({
      offset: 0,
      ...(search.trim() && { search: search.trim() }),
      ...(c && value !== '' && { filter: [{ field, op: c.kind === 'text' ? 'contains' : c.multiple ? 'in' : 'equals', value: c.multiple ? [typed] : typed }] }),
    })
  }
  const title = columns.find((c) => c.kind === 'text')?.key ?? columns[0]?.key
  const filterOn = columns.find((c) => c.key === field)
  if (duplicates) return <Duplicates w={w} table={table} back={() => setDuplicates(false)} />
  if (editing)
    return (
      <Editor
        w={w}
        table={table}
        fields={fields}
        row={editing}
        back={() => setEditing(undefined)}
        done={(text) => {
          setEditing(undefined)
          setSaved(text)
          reload()
        }}
      />
    )
  return (
    <section>
      <Back go={() => go({ screen: 'database' })}>Database</Back>
      <h1>{table.label}</h1>
      <p className="quiet">{usedBy(table) ? 'Used by ' + usedBy(table) : 'Not used by an app'}</p>
      {saved && (
        <p className="notice" role="status">
          {saved}
        </p>
      )}
      <form className="bar" onSubmit={apply}>
        <input type="search" aria-label="Search records" placeholder="Search records" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Filter field" value={field} onChange={(e) => (setField(e.target.value), setValue(''))}>
          <option value="">No filter</option>
          {columns
            .filter((c) => EDITABLE.includes(c.kind))
            .map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
        </select>
        {filterOn && <Input label="Filter value" c={{ ...filterOn, multiple: false }} value={value} set={(x) => setValue(x == null ? '' : String(x))} />}
        <button>Show</button>
      </form>
      <div className="actions">
        {fields.length > 0 && <button onClick={() => (setSaved(''), setEditing({ data: {} }))}>Add record</button>}
        <button onClick={() => setDuplicates(true)}>Find duplicates</button>
      </div>
      <Problem error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <p className="quiet">{data.total === 1 ? '1 record' : data.total + ' records'}</p>
          <div className="records">
            {data.rows.map((r: Json) => (
              <article key={r.id} aria-label={shown(r.data[title])}>
                <header>
                  <b>{shown(r.data[title], data.names)}</b>
                  {fields.length > 0 && (
                    <button aria-label={'Edit ' + shown(r.data[title])} onClick={() => (setSaved(''), setEditing(r))}>
                      Edit
                    </button>
                  )}
                </header>
                <dl>
                  {columns
                    .filter((c) => c.key !== title && r.data[c.key] != null && r.data[c.key] !== '')
                    .map((c) => (
                      <div key={c.key}>
                        <dt>{c.label}</dt>
                        <dd>{shown(r.data[c.key], data.names)}</dd>
                      </div>
                    ))}
                </dl>
              </article>
            ))}
          </div>
          {!data.rows.length && <Empty>No records match.</Empty>}
          <div className="pages">
            {query.offset > 0 && <button onClick={() => setQuery({ ...query, offset: query.offset - SIZE })}>Previous</button>}
            {query.offset + SIZE < data.total && <button onClick={() => setQuery({ ...query, offset: query.offset + SIZE })}>Next</button>}
          </div>
        </>
      )}
    </section>
  )
}

function Input({ c, value, set, label }: { c: Json; value: any; set: (v: any) => void; label?: string }) {
  const text = value == null ? '' : String(value)
  const props = { 'aria-label': label ?? c.label, value: text }
  if (c.kind === 'boolean')
    return (
      <select {...props} onChange={(e) => set(e.target.value === '' ? null : e.target.value === 'true')}>
        <option value="">Not set</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    )
  if (c.kind === 'select' && !c.multiple)
    return (
      <select {...props} onChange={(e) => set(e.target.value || null)}>
        <option value="">Not set</option>
        {(c.choices ?? []).map((x: string) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    )
  if (c.multiple)
    return <input aria-label={label ?? c.label} value={(value ?? []).join(', ')} onChange={(e) => set(e.target.value.split(',').map((x) => x.trimStart()))} />
  if (c.kind === 'number' || c.kind === 'money') return <input {...props} type="number" step="any" onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))} />
  if (c.kind === 'date') return <input {...props} value={text.slice(0, 10)} type="date" onChange={(e) => set(e.target.value || null)} />
  return text.length > 80 ? <textarea {...props} rows={4} onChange={(e) => set(e.target.value || null)} /> : <input {...props} onChange={(e) => set(e.target.value || null)} />
}

function Editor({ w, table, fields, row, back, done }: { w: string; table: Json; fields: Json[]; row: Json; back: () => void; done: (text: string) => void }) {
  const [base, setBase] = useState(row),
    [draft, setDraft] = useState<Json>({}),
    [key, setKey] = useState(() => crypto.randomUUID()),
    [newer, setNewer] = useState<Json>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<any>()
  const changed = fields.filter((c) => c.key in draft && JSON.stringify(draft[c.key] ?? null) !== JSON.stringify(base.data[c.key] ?? null))
  const change = (k: string, x: any) => {
    setDraft({ ...draft, [k]: x })
    setKey(crypto.randomUUID())
  }
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    const values = Object.fromEntries(changed.map((c) => [c.key, c.multiple ? draft[c.key].map((x: string) => x.trim()).filter(Boolean) : draft[c.key]]))
    try {
      await request(w, 'save_records', {
        requestKey: key,
        changes: [base.id ? { kind: 'update_record', table: table.id, id: base.id, expectedVersion: base.version, values } : { kind: 'create_record', table: table.id, values }],
      })
      done(base.id ? 'Saved: ' + changed.map((c) => c.label).join(', ') : 'Record added')
    } catch (e: any) {
      // Someone saved first. Nothing was overwritten: show their values beside this edit.
      if (e.code === 'stale_value' || e.code === 'stale_version') {
        const { rows } = await request(w, 'query_records', { table: table.id, ids: [base.id] }).catch(() => ({ rows: [] }))
        if (rows[0]) {
          setNewer(rows[0])
          return
        }
      }
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const take = (keep: boolean) => {
    setBase(newer!)
    if (!keep) setDraft({})
    setKey(crypto.randomUUID())
    setNewer(undefined)
  }
  return (
    <form onSubmit={save}>
      <Back go={back}>{table.label}</Back>
      <h1>{base.id ? 'Edit record' : 'Add record'}</h1>
      <Problem error={error} />
      {newer && (
        <section className="notice" role="alert">
          <p>
            <b>Someone changed this record while you were editing.</b> Your edit was not saved.
          </p>
          <dl>
            {fields
              .filter((c) => JSON.stringify(newer.data[c.key] ?? null) !== JSON.stringify(base.data[c.key] ?? null))
              .map((c) => (
                <div key={c.key}>
                  <dt>{c.label}</dt>
                  <dd>
                    Now {shown(newer.data[c.key])}
                    {c.key in draft && <> · yours {shown(draft[c.key])}</>}
                  </dd>
                </div>
              ))}
          </dl>
          <div className="actions">
            <button type="button" onClick={() => take(false)}>
              Use the newer record
            </button>
            <button type="button" onClick={() => take(true)}>
              Keep my edit and check again
            </button>
          </div>
        </section>
      )}
      <div className="fields">
        {fields.map((c) => (
          <label key={c.key}>
            <span>
              {c.label}
              {c.required && <Tag>Required</Tag>}
            </span>
            <Input c={c} value={c.key in draft ? draft[c.key] : base.data[c.key]} set={(x) => change(c.key, x)} />
          </label>
        ))}
      </div>
      <p className="quiet">{changed.length ? 'Changed: ' + changed.map((c) => c.label).join(', ') : 'No changes yet.'}</p>
      <div className="actions">
        <button className="primary" disabled={busy || !!newer || !changed.length}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={back}>
          Cancel
        </button>
      </div>
    </form>
  )
}

function Duplicates({ w, table, back }: { w: string; table: Json; back: () => void }) {
  const keys: Json[] = table.columns.filter((c: Json) => ['text', 'date', 'number', 'select'].includes(c.kind) && !c.derivation)
  const [by, setBy] = useState<string>(keys.find((c) => c.kind === 'text')?.key ?? keys[0]?.key ?? '')
  const { data, error, reload } = useLoad(() => (by ? request(w, 'find_duplicates', { table: table.id, by: [by] }) : Promise.resolve({ groups: [] })), [w, table.id, by])
  const label = (k: string) => table.columns.find((c: Json) => c.key === k)?.label ?? k
  return (
    <section>
      <Back go={back}>{table.label}</Back>
      <h1>Possible duplicates</h1>
      <label className="bar">
        Compare by
        <select value={by} onChange={(e) => setBy(e.target.value)}>
          {keys.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <Problem error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data?.groups.map((g: Json, n: number) => (
        <article key={n}>
          <b>
            {shown(g.rows[0].data[by])} · {g.total} records
          </b>
          <p>{g.differingFields.length ? 'Different: ' + g.differingFields.map(label).join(', ') : 'Every field matches.'}</p>
          {g.differingFields.slice(0, 6).map((k: string) => (
            <p className="quiet" key={k}>
              {label(k)}: {g.rows.map((r: Json) => shown(r.data[k])).join(' | ')}
            </p>
          ))}
          {g.truncated && <p className="quiet">Only some of these records are shown.</p>}
        </article>
      ))}
      {data && !data.groups.length && <Empty>No duplicates found.</Empty>}
      <p className="quiet">Nothing is merged here. Ask {hostName} to prepare a merge, then approve it on the website.</p>
      <button onClick={() => openLink(websiteUrl({ workspace: w, screen: 'database', tableId: table.id }))}>Open table on website</button>
    </section>
  )
}
