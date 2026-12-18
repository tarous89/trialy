// Hand-written stand-ins for what the phase 1 compiler will generate: the statements of
// the section 20 workload, each in two spellings. In `text` a value is read from the
// transaction setting through one materialised CTE (so the document is parsed once per
// statement and each value is an InitPlan, evaluated once, usable as an index key). In
// `bound` the same value is a $n parameter, for the conventional-transaction form.
//
// Identifiers come from the catalog objects passed in, never from a value.

const ARGS = "a as materialized (select current_setting('platform.args')::jsonb as j)"

function accessor(prefix) {
  const values = []
  return {
    values,
    text: (path, type) => `(select (j #>> '{${[...prefix, ...path].join(',')}}')::${type} from a)`,
    bound: (value, type) => { values.push(value); return `$${values.length}::${type}` },
  }
}

const COLUMNS = 'id, _version, c_name, c_status, c_amount, c_due, c_done, c_code'

function pageSql(table, where, order, limit, offset) {
  return `page as (select ${COLUMNS} from ${table} where _archived_at is null and ${where} order by ${order} limit ${limit} offset ${offset})
select json_build_object('rows', coalesce((select json_agg(page) from page), '[]'::json),
  'total', (select count(*) from ${table} where _archived_at is null and ${where})) as r`
}

// A page of 25, filtered and sorted on indexed columns, with its count.
export function page(table, q, prefix = ['q']) {
  const a = accessor(prefix)
  const text = `with ${ARGS}, ` + pageSql(table.physical, `c_status = ${a.text(['status'], 'text')}`, 'c_due desc, id', 25, a.text(['offset'], 'int'))
  const b = accessor(prefix)
  const status = b.bound(q.status, 'text'); const offset = b.bound(q.offset, 'int')
  return { args: q, text, bound: { text: 'with ' + pageSql(table.physical, `c_status = ${status}`, 'c_due desc, id', 25, offset), values: b.values } }
}

// A search for a term of three or more characters, newest first.
export function search(table, q, prefix = ['q']) {
  const a = accessor(prefix)
  const like = term => `_search like '%' || lower(${term}) || '%'`
  const text = `with ${ARGS}, ` + pageSql(table.physical, like(a.text(['term'], 'text')), '_updated_at desc, id', 25, 0)
  const b = accessor(prefix)
  return { args: q, text, bound: { text: 'with ' + pageSql(table.physical, like(b.bound(q.term, 'text')), '_updated_at desc, id', 25, 0), values: b.values } }
}

// The same search through a materialised set of matching ids, which always takes the trigram
// index: the plan no longer depends on how common the planner guesses the term to be.
export function searchMatched(table, q, prefix = ['q']) {
  const body = term => `m as materialized (select id from ${table.physical} where _archived_at is null and _search like '%' || lower(${term}) || '%'),
page as (select ${COLUMNS} from ${table.physical} where id in (select id from m) order by _updated_at desc, id limit 25)
select json_build_object('rows', coalesce((select json_agg(page) from page), '[]'::json), 'total', (select count(*) from m)) as r`
  const a = accessor(prefix)
  const b = accessor(prefix)
  return { args: q, text: `with ${ARGS}, ` + body(a.text(['term'], 'text')), bound: { text: 'with ' + body(b.bound(q.term, 'text')), values: b.values } }
}

// The default page of a table: newest first, no filter, no count.
export function recent(table, q, prefix = ['q']) {
  const a = accessor(prefix)
  const body = limit => `page as (select ${COLUMNS} from ${table.physical} where _archived_at is null order by _updated_at desc, id limit ${limit})
select json_build_object('rows', coalesce((select json_agg(page) from page), '[]'::json)) as r`
  const b = accessor(prefix)
  return { args: q, text: `with ${ARGS}, ` + body(a.text(['limit'], 'int')), bound: { text: 'with ' + body(b.bound(q.limit, 'int')), values: b.values } }
}

const SETTABLE = { c_name: 'text', c_status: 'text', c_amount: 'double precision', c_due: 'date', c_done: 'boolean', c_notes: 'text' }

// One statement for a whole save, changes grouped by kind (section 8.2 step 4).
// q = {updates: [{id, expected, ...values}], creates: [{id, ...values}], n}
export function saveGrouped(table, q, prefix = ['q']) {
  const record = Object.entries(SETTABLE).map(([k, t]) => `${k} ${t}`).join(', ')
  const body = (doc, user) => `u as (
    update ${table.physical} t set ${Object.keys(SETTABLE).map(k => `${k} = case when e ? '${k}' then c.${k} else t.${k} end`).join(', ')},
      _version = t._version + 1, _updated_at = now(), _updated_by = ${user}
    from jsonb_array_elements(${doc} -> 'updates') e, jsonb_to_record(e) as c(id uuid, expected int, ${record})
    where t.id = c.id and t._version = c.expected returning t.id, t._version),
  i as (
    insert into ${table.physical}(id, ${Object.keys(SETTABLE).join(', ')}, c_code, _created_by, _updated_by)
    select c.id, ${Object.keys(SETTABLE).map(k => 'c.' + k).join(', ')}, c.c_code, ${user}, ${user}
    from jsonb_to_recordset(${doc} -> 'creates') as c(id uuid, c_code text, ${record}) returning id, _version),
  r as (update _rev set rev = rev + 1 where table_id = '${table.id}' returning rev)
select json_build_object(
  'n', platform.require_rows((select count(*) from u) + (select count(*) from i), (${doc} ->> 'n')::bigint),
  'rows', (select json_agg(u) from u), 'created', (select json_agg(i) from i), 'rev', (select rev from r)) as r`
  const path = prefix.join(',')
  return {
    args: q,
    text: `with ${ARGS}, ` + body(`(select j #> '{${path}}' from a)`, "(select j ->> 'user' from a)"),
    bound: { text: 'with ' + body('$1::text::jsonb', '$2::text'), values: [JSON.stringify(q), 'user'] },
  }
}

// The same save with one modifying expression per change, for the comparison of 8.2.
export function savePerChange(table, q, prefix = ['q']) {
  const at = (...path) => `(select j #>> '{${[...prefix, ...path].join(',')}}' from a)`
  const parts = []
  q.updates.forEach((change, n) => {
    const sets = Object.keys(change).filter(k => k in SETTABLE).map(k => `${k} = ${at('updates', n, k)}::${SETTABLE[k]}`)
    parts.push(`u${n} as (update ${table.physical} set ${sets.join(', ')}, _version = _version + 1, _updated_at = now(), _updated_by = (select j ->> 'user' from a)
      where id = ${at('updates', n, 'id')}::uuid and _version = ${at('updates', n, 'expected')}::int returning id, _version)`)
  })
  q.creates.forEach((change, n) => {
    const keys = Object.keys(change).filter(k => k in SETTABLE)
    parts.push(`i${n} as (insert into ${table.physical}(id, c_code, ${keys.join(', ')}) values (${at('creates', n, 'id')}::uuid, ${at('creates', n, 'c_code')},
      ${keys.map(k => `${at('creates', n, k)}::${SETTABLE[k]}`).join(', ')}) returning id, _version)`)
  })
  const names = [...q.updates.map((_, n) => `u${n}`), ...q.creates.map((_, n) => `i${n}`)]
  parts.push(`r as (update _rev set rev = rev + 1 where table_id = '${table.id}' returning rev)`)
  const text = `with ${ARGS}, ${parts.join(',\n')}
select json_build_object('n', platform.require_rows(${names.map(n => `(select count(*) from ${n})`).join(' + ')}, ${q.n}),
  'rows', (select json_agg(x) from (${names.map(n => `select * from ${n}`).join(' union all ')}) x), 'rev', (select rev from r)) as r`
  return { args: q, text }
}

// Builds the request of several statements: args carries each statement's values under q.<n>.
export function request(context, parts) {
  const args = { ...context, q: parts.map(p => p.args) }
  return { args, statements: parts.map(p => ({ text: p.text, bound: p.bound })) }
}
