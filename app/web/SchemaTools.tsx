import { useState } from 'react'
type Json = Record<string, any>
type Props = { workspaceId: string; call: (name: string, args: Json) => Promise<any> }
export function SchemaTools({ workspaceId, call }: Props) {
  const [schema, set] = useState<Json>(),
    [history, historyOf] = useState<Json>(),
    [error, notice] = useState(''),
    [busy, wait] = useState(false)
  const [table, choose] = useState(''),
    [action, mode] = useState('duplicates'),
    [from, source] = useState(''),
    [into, target] = useState('')
  const [groups, results] = useState<Json[]>(),
    [rule, prefer] = useState('prefer_non_empty'),
    [mapping, map] = useState<Json>({})
  const [by, selectKey] = useState(''),
    [match, matchOn] = useState(''),
    [name, rename] = useState('')
  const tables: Json[] = schema?.tables ?? [],
    t = tables.find((x) => x.id === table),
    dest = tables.find((x) => x.id === into)
  const fields: Json[] = t?.columns ?? [],
    origin = fields.find((f) => f.key === from)
  function clear() {
    source('')
    target('')
    results(undefined)
    map({})
    selectKey('')
    matchOn('')
    rename('')
    notice('')
  }
  async function run(fn: () => Promise<void>) {
    wait(true)
    notice('')
    try {
      await fn()
    } catch (e: any) {
      notice(e.message)
    } finally {
      wait(false)
    }
  }
  const load = () =>
    run(async () => {
      const [s, h] = await Promise.all([
        call('describe_schema', { workspaceId }),
        call('schema_history', { workspaceId }),
      ])
      set(s)
      historyOf(h)
      choose(s.tables[0]?.id ?? '')
      clear()
    })
  const review = (step: Json) =>
    run(async () => {
      const p = await call('plan_schema_change', { workspaceId, steps: [step], schemaVersion: schema!.schemaVersion })
      location.assign('/?workspaceId=' + workspaceId + '&platformReview=' + p.id)
    })
  const options = (items: Json[]) =>
    items.map((f) => (
      <option key={f.key} value={f.key}>
        {f.label} · {f.key}
      </option>
    ))
  const find = () =>
    run(async () => results((await call('find_duplicates', { workspaceId, table, ...(by && { by: [by] }) })).groups))
  const changes = history?.canManage
  return (
    <details
      className="schema-tools"
      style={{ padding: '10px 20px', maxHeight: '60vh', overflow: 'auto' }}
      onToggle={(e) => {
        if (e.currentTarget.open && !schema && !busy) load()
      }}
    >
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Schema tools</summary>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking the workspace…</p>}
      {schema && (
        <fieldset disabled={busy} style={{ border: 0, padding: '12px 0', display: 'grid', gap: 12 }}>
          <div>
            <label>
              Source table{' '}
              <select
                value={table}
                onChange={(e) => {
                  choose(e.target.value)
                  clear()
                }}
              >
                {tables.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>{' '}
            <button onClick={load}>Refresh schema</button>
          </div>
          {t && (
            <>
              <div>
                {t.bindings.length ? 'Used by ' + t.bindings.map((b: Json) => b.name).join(', ') : 'No connected apps'}{' '}
                · {t.count ?? t.estimate ?? 'Unknown'} {t.count === undefined ? 'estimated rows' : 'rows'}{' '}
                <button
                  onClick={() =>
                    run(async () => {
                      const exact = await call('describe_schema', { workspaceId, table, exact: true })
                      set({ ...schema, tables: tables.map((x) => (x === t ? exact.tables[0] : x)) })
                    })
                  }
                >
                  Count values
                </button>
              </div>
              <table style={{ textAlign: 'left' }}>
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Kind</th>
                    <th>Populated</th>
                    <th>Connected apps</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((f) => (
                    <tr key={f.id}>
                      <td>
                        {f.label} · {f.key}
                      </td>
                      <td>
                        {f.kind}
                        {f.derivation ? ' · calculated' : ''}
                        {f.indexed ? ' · indexed' : ''}
                      </td>
                      <td>{f.populated ?? (f.unused ? 'Unused' : '—')}</td>
                      <td>
                        {t.bindings
                          .filter((b: Json) => !b.fields.length || b.fields.some((x: Json) => x.columnId === f.id))
                          .map((b: Json) => b.name)
                          .join(', ') || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {schema.similarTables
                .filter((p: string[]) => p.includes(table))
                .map((p: string[]) => (
                  <div key={p.join()}>
                    Similar table · {tables.find((a) => a.id !== table && p.includes(a.id))?.label}
                  </div>
                ))}
              {t.similarColumns.map((p: string[]) => (
                <div key={p.join()}>Similar fields · {p.join(', ')}</div>
              ))}
              <label>
                Action{' '}
                <select
                  value={action}
                  onChange={(e) => {
                    mode(e.target.value)
                    clear()
                  }}
                >
                  <option value="duplicates">Find duplicates</option>
                  {changes && (
                    <>
                      <option value="merge_tables">Merge tables</option>
                      <option value="merge_columns">Merge columns</option>
                      <option value="rename_table">Rename table</option>
                      <option value="archive_table">Archive table</option>
                    </>
                  )}
                </select>
              </label>
              {changes && ['duplicates', 'merge_tables', 'merge_columns'].includes(action) && (
                <label>
                  When values differ{' '}
                  <select value={rule} onChange={(e) => prefer(e.target.value)}>
                    <option value="prefer_non_empty">Fill empty values</option>
                    <option value="keep_into">Keep destination values</option>
                    <option value="keep_from">Use source values</option>
                    {action === 'merge_columns' && <option value="concatenate">Join text</option>}
                  </select>
                </label>
              )}
              {action === 'duplicates' && (
                <>
                  <div>
                    <label>
                      Compare by{' '}
                      <select
                        value={by}
                        onChange={(e) => {
                          selectKey(e.target.value)
                          results(undefined)
                        }}
                      >
                        <option value="">Unique fields or first text field</option>
                        {options(fields)}
                      </select>
                    </label>{' '}
                    <button onClick={find}>Find duplicates</button>
                  </div>
                  {groups?.length === 0 && <div>No duplicates found</div>}
                  {groups?.map((g) => (
                    <div key={g.rows[0].id}>
                      <b>{g.total} matches</b> · Different fields · {g.differingFields.join(', ') || 'None'}
                      {g.rows.map((r: Json) => (
                        <div key={r.id} style={{ overflowWrap: 'anywhere' }}>
                          {Object.values(r.data)
                            .filter((x) => x != null)
                            .join(' · ')}{' '}
                          {changes && !g.truncated && (
                            <button
                              onClick={() =>
                                review({
                                  kind: 'merge_rows',
                                  table,
                                  keep: r.id,
                                  absorb: g.rows.filter((x: Json) => x !== r).map((x: Json) => x.id),
                                  field_rule: rule,
                                })
                              }
                            >
                              Keep this row and review merge
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  ))}
                </>
              )}
              {action === 'merge_columns' && (
                <>
                  <label>
                    Archive field{' '}
                    <select
                      value={from}
                      onChange={(e) => {
                        source(e.target.value)
                        target('')
                      }}
                    >
                      <option value="">Choose field</option>
                      {options(fields.filter((x) => !x.derivation))}
                    </select>
                  </label>
                  <label>
                    Keep field{' '}
                    <select value={into} onChange={(e) => target(e.target.value)}>
                      <option value="">Choose field</option>
                      {options(fields.filter((x) => !x.derivation && x !== origin && x.kind === origin?.kind))}
                    </select>
                  </label>
                  <div>
                    <button disabled={!into} onClick={() => review({ kind: action, table, from, into, rule })}>
                      Review column merge
                    </button>
                  </div>
                </>
              )}
              {action === 'merge_tables' && (
                <>
                  <label>
                    Merge into{' '}
                    <select
                      value={into}
                      onChange={(e) => {
                        target(e.target.value)
                        map({})
                        matchOn('')
                      }}
                    >
                      <option value="">Choose destination</option>
                      {tables
                        .filter((a) => a !== t)
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.label}
                          </option>
                        ))}
                    </select>
                  </label>
                  {dest && (
                    <>
                      <p>
                        Matching field keys connect automatically. Unmapped values stay in the archived table for 90
                        days.
                      </p>
                      {fields.map((f) => (
                        <label key={f.key}>
                          {f.label} →{' '}
                          <select
                            value={mapping[f.key] ?? ''}
                            onChange={(e) => map({ ...mapping, [f.key]: e.target.value })}
                          >
                            <option value="">Same key if available</option>
                            {options(dest.columns.filter((x: Json) => x.kind === f.kind))}
                          </select>
                        </label>
                      ))}
                      <label>
                        Match rows by{' '}
                        <select value={match} onChange={(e) => matchOn(e.target.value)}>
                          <option value="">Append every row</option>
                          {options(fields.filter((f) => !f.derivation && !f.multiple))}
                        </select>
                      </label>
                      <div>
                        <button
                          onClick={() =>
                            review({
                              kind: action,
                              from: table,
                              into,
                              rule,
                              column_map: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)),
                              ...(match && { match: [match] }),
                            })
                          }
                        >
                          Review table merge
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
              {action === 'rename_table' && (
                <div>
                  <label>
                    New table name <input value={name} onChange={(e) => rename(e.target.value)} />
                  </label>{' '}
                  <button disabled={!name.trim()} onClick={() => review({ kind: action, table, label: name })}>
                    Review rename
                  </button>
                </div>
              )}
              {action === 'archive_table' && (
                <div>
                  <button onClick={() => review({ kind: action, table })}>Review archive</button>
                </div>
              )}
            </>
          )}
          {history?.merges.map((m: Json) => (
            <div key={m.requestId}>
              {m.label} · Merged {m.kind} · Recover until {new Date(m.expiresAt).toLocaleDateString()}{' '}
              <button onClick={() => review({ kind: 'restore_merge', requestId: m.requestId })}>Review recovery</button>
            </div>
          ))}
          {history?.archived
            .filter(
              (a: Json) =>
                !history.merges.some(
                  (m: Json) => m.source === a.table && (m.kind === 'tables' || m.kind === 'columns'),
                ),
            )
            .map((a: Json) => (
              <div key={a.table + a.column}>
                {a.label}{' '}
                <button
                  onClick={() =>
                    review({ kind: a.column ? 'restore_column' : 'restore_table', table: a.table, column: a.column })
                  }
                >
                  Review restore
                </button>
              </div>
            ))}
        </fieldset>
      )}
    </details>
  )
}
