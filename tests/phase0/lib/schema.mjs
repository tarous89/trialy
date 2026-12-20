// The part of the data core that phase 0 needs in order to measure it: the request
// functions, a workspace with its role, a workspace table with its indexes and audit
// triggers. Throwaway: phase 1 builds the real ones in app/server.
import crypto from 'node:crypto'

export const CONTROL_PLANE = `
create schema if not exists platform;

create table if not exists platform.workspaces(
  id uuid primary key,
  name text not null,
  schema_name text not null unique,
  db_role text not null unique,
  access_version bigint not null default 1,
  schema_version bigint not null default 1,
  home_version bigint not null default 1,
  archived_at timestamptz);

create table if not exists platform.apps(
  id uuid primary key, workspace_id uuid not null references platform.workspaces, name text not null, archived_at timestamptz);
create index if not exists apps_workspace on platform.apps(workspace_id);
create table if not exists platform.workspace_members(
  workspace_id uuid not null references platform.workspaces, user_id text not null, primary key(workspace_id, user_id));
create index if not exists workspace_members_user on platform.workspace_members(user_id);

-- Reads its arguments from the transaction setting platform.args (section 7.1).
create or replace function platform.begin_request() returns bigint language plpgsql as $$
declare
  a jsonb := current_setting('platform.args')::jsonb;
  w platform.workspaces;
  rev bigint;
begin
  if not pg_try_advisory_xact_lock_shared(hashtextextended(a->>'workspace', 0)) then
    raise exception 'schema change in progress' using errcode = 'PV004';
  end if;
  select * into w from platform.workspaces where id = (a->>'workspace')::uuid;
  if not found then raise exception 'workspace not found' using errcode = 'PV000'; end if;
  if w.access_version <> (a->>'accessVersion')::bigint or w.schema_version <> (a->>'schemaVersion')::bigint then
    raise exception 'stale % %', w.access_version, w.schema_version using errcode = 'PV001';
  end if;
  if w.archived_at is not null and coalesce((a->>'write')::boolean, false) then
    raise exception 'workspace archived' using errcode = 'PV002';
  end if;
  perform set_config('search_path', w.schema_name || ', pg_temp', true);
  perform set_config('lock_timeout', '3000', true);
  perform set_config('platform.deadline',
    (clock_timestamp() + make_interval(secs => coalesce((a->>'budgetMs')::numeric, 15000) / 1000.0))::text, true);
  perform set_config('platform.user', coalesce(a->>'user', ''), true);
  perform set_config('platform.principal', coalesce(a->>'principal', ''), true);
  perform set_config('platform.app', coalesce(a->>'app', ''), true);
  perform set_config('platform.request', coalesce(a->>'request', ''), true);
  execute format('select coalesce(sum(rev), 0) from %I._rev', w.schema_name) into rev;
  perform set_config('role', w.db_role, true);
  return rev;
end $$;

-- The request deadline: statement_timeout becomes the time left, PV008 when none is left.
create or replace function platform.tick() returns void language plpgsql as $$
declare left_ms int := (extract(epoch from current_setting('platform.deadline')::timestamptz - clock_timestamp()) * 1000)::int;
begin
  if left_ms <= 0 then raise exception 'request deadline passed' using errcode = 'PV008'; end if;
  perform set_config('statement_timeout', left_ms::text, true);
end $$;

create or replace function platform.require_rows(changed bigint, expected bigint) returns bigint language plpgsql as $$
begin
  if changed <> expected then raise exception 'changed % of %', changed, expected using errcode = 'PV003'; end if;
  return changed;
end $$;

-- Form B: the whole request as one function call with one bound parameter.
create or replace function platform.run_request(a jsonb, statements text[]) returns setof jsonb language plpgsql as $$
declare s text; r jsonb;
begin
  perform set_config('platform.args', a::text, true);
  return next to_jsonb(platform.begin_request());
  foreach s in array statements loop
    perform platform.tick();
    execute s into r;
    return next r;
  end loop;
end $$;

-- One insert into the log for all rows of a statement (section 10.2).
create or replace function platform.audit_rows() returns trigger language plpgsql as $$
declare
  principal text := current_setting('platform.principal', true);
  head text;
begin
  if principal is null or principal = '' then
    raise exception 'a change without an actor is refused' using errcode = 'PV010';
  end if;
  head := format('insert into %I._audit(request_id, user_id, principal, app_id, action, table_id, row_id, changes) select %L::uuid, %L, %L, %L::uuid, ',
    tg_table_schema, nullif(current_setting('platform.request', true), ''), current_setting('platform.user', true), principal,
    nullif(current_setting('platform.app', true), ''));
  if tg_op = 'INSERT' then
    execute head || format($f$'row.insert', %L::uuid, n.id,
      (select jsonb_object_agg(e.key, jsonb_build_array(null, e.value)) from jsonb_each(to_jsonb(n)) e where e.key like 'c\_%%' and e.value <> 'null'::jsonb)
      from new_rows n$f$, tg_argv[0]);
  elsif tg_op = 'UPDATE' then
    execute head || format($f$case when o._archived_at is null and n._archived_at is not null then 'row.archive'
        when o._archived_at is not null and n._archived_at is null then 'row.restore' else 'row.update' end, %L::uuid, n.id,
      (select jsonb_object_agg(e.key, jsonb_build_array(j.old -> e.key, e.value)) from jsonb_each(j.new) e
        where e.key like 'c\_%%' and (j.old -> e.key) is distinct from e.value)
      from old_rows o join new_rows n on n.id = o.id, lateral (select to_jsonb(o) as old, to_jsonb(n) as new) j$f$, tg_argv[0]);
  else
    execute head || format($f$'row.delete', %L::uuid, o.id,
      (select jsonb_object_agg(e.key, jsonb_build_array(e.value, null)) from jsonb_each(to_jsonb(o)) e where e.key like 'c\_%%' and e.value <> 'null'::jsonb)
      from old_rows o$f$, tg_argv[0]);
  end if;
  return null;
end $$;

create or replace function platform.audit_frozen() returns trigger language plpgsql as $$
begin raise exception 'the log cannot be changed' using errcode = 'PV011'; end $$;
`

const hex = n => crypto.randomBytes(n).toString('hex')

// Creates a workspace: its schema, its role without login, the log, the revisions.
export async function createWorkspace(sql, name) {
  const id = crypto.randomUUID()
  const key = id.replaceAll('-', '')
  const schema = `ws_${key}`
  const role = `wsr_${key}`
  const [{ me }] = await sql`select current_user as me`
  await sql.begin(async t => {
    // Two workspaces created at once both change the grants on schema platform and on the
    // login role ("tuple concurrently updated", measured): creation is serialised.
    await t.unsafe(`
      select pg_advisory_xact_lock(hashtext('platform.create_workspace'));
      create role ${role} nologin;
      grant ${role} to ${me} with inherit false, set true;
      create schema ${schema};
      grant usage on schema ${schema} to ${role};
      grant usage on schema platform to ${role};
      alter default privileges in schema ${schema} grant select, insert, update on tables to ${role};
      create table ${schema}._audit(
        seq bigint generated always as identity primary key,
        at timestamptz not null default now(),
        request_id uuid, user_id text, principal text, app_id uuid, action text not null,
        table_id uuid, row_id uuid, changes jsonb, detail jsonb, "authorization" jsonb);
      create index on ${schema}._audit(table_id, row_id, seq desc);
      create index on ${schema}._audit(at desc);
      create index on ${schema}._audit(request_id);
      revoke update on ${schema}._audit from ${role};
      create trigger frozen before update or delete on ${schema}._audit for each statement execute function platform.audit_frozen();
      create table ${schema}._rev(table_id uuid primary key, rev bigint not null default 0);
      create table ${schema}._project_rows(project_id uuid, table_id uuid, row_id uuid, primary key(project_id, table_id, row_id));
      grant delete on ${schema}._project_rows to ${role};`)
    await t`insert into platform.workspaces(id, name, schema_name, db_role) values (${id}, ${name}, ${schema}, ${role})`
  })
  return { id, schema, role, tables: [] }
}

// The measured table shape: text, choice, number, date, yes/no, a single link, a unique key.
export async function createTable(sql, workspace, { owners = null, indexed = true } = {}) {
  const id = crypto.randomUUID()
  const t = `t_${hex(8)}`
  const s = workspace.schema
  const link = owners ? `, c_owner uuid references ${s}.${owners.physical} on delete set null` : ''
  await sql.unsafe(`
    create table ${s}.${t}(
      id uuid primary key default gen_random_uuid(),
      _version integer not null default 1,
      _created_at timestamptz not null default now(),
      _updated_at timestamptz not null default now(),
      _created_by text, _updated_by text, _archived_at timestamptz,
      c_name text, c_status text, c_amount double precision, c_due date, c_done boolean, c_notes text, c_code text${link},
      _search text generated always as (lower(coalesce(c_name, '') || ' ' || coalesce(c_status, '') || ' ' || coalesce(c_notes, ''))) stored);
    create index on ${s}.${t}(_updated_at desc, id) where _archived_at is null;
    create unique index on ${s}.${t}(c_code) where _archived_at is null;
    create index on ${s}.${t} using gin (_search gin_trgm_ops);
    ${owners ? `create index on ${s}.${t}(c_owner);` : ''}
    ${indexed ? `create index on ${s}.${t}(c_status, c_due desc, id) where _archived_at is null;` : ''}
    create trigger audit_insert after insert on ${s}.${t} referencing new table as new_rows for each statement execute function platform.audit_rows('${id}');
    create trigger audit_update after update on ${s}.${t} referencing old table as old_rows new table as new_rows for each statement execute function platform.audit_rows('${id}');
    create trigger audit_delete after delete on ${s}.${t} referencing old table as old_rows for each statement execute function platform.audit_rows('${id}');
    insert into ${s}._rev(table_id) values ('${id}');`)
  const table = { id, physical: t, owners }
  workspace.tables.push(table)
  return table
}

export const STATUSES = ['planned', 'active', 'on hold', 'done', 'cancelled']

// Fills a table without writing the log, as a seed and not as an import.
export async function fillTable(sql, workspace, table, rows) {
  const s = workspace.schema
  await sql.begin(async t => {
    await t.unsafe(`alter table ${s}.${table.physical} disable trigger user`)
    await t.unsafe(`
      insert into ${s}.${table.physical}(c_name, c_status, c_amount, c_due, c_done, c_notes, c_code${table.owners ? ', c_owner' : ''}, _updated_at)
      select 'Item ' || g || ' ' || md5(g::text || '${table.physical}'),
        (array['planned','active','on hold','done','cancelled'])[1 + (g % 5)],
        round((random() * 100000)::numeric, 2), date '2024-01-01' + (g % 1500), g % 3 = 0,
        'Note ' || md5((g * 7)::text) || ' ' || md5((g * 13)::text), 'K-' || g
        ${table.owners ? `, o.ids[1 + (g % array_length(o.ids, 1))]` : ''},
        now() - make_interval(secs => g)
      from generate_series(1, ${rows}) g ${table.owners ? `, (select array_agg(id) ids from ${s}.${table.owners.physical}) o` : ''}`)
    await t.unsafe(`alter table ${s}.${table.physical} enable trigger user`)
  })
  await sql.unsafe(`analyze ${s}.${table.physical}`)
}

export async function dropEverything(sql) {
  const roles = await sql`select db_role, schema_name from platform.workspaces`.catch(() => [])
  for (const { db_role, schema_name } of roles) {
    await sql.unsafe(`drop schema if exists ${schema_name} cascade`)
    await sql.unsafe(`drop owned by ${db_role}; drop role if exists ${db_role}`).catch(() => {})
  }
  await sql.unsafe('drop schema if exists platform cascade')
}
