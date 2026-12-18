-- Control plane of the TrialAgents Platform (TECHNICAL_SCOPE.md 6.2).
-- Idempotent and additive: it may be applied any number of times and never drops or
-- rewrites anything. Applied under pg_advisory_xact_lock(hashtext('platform.schema.v1')).
--
-- Reading order: tables, then the request functions (7.1), then access versions (9.3),
-- then the workspace log (10.2), then row security and grants (9.5).

create schema if not exists platform;

-- The digest of the version of this file that was applied last (see applySchema).
create table if not exists platform.schema_applied(one boolean primary key default true check (one), digest text not null, at timestamptz not null default now());

-- ---------------------------------------------------------------------------------------
-- Global tables: no workspace column, no row policy, no grant to workspace roles (9.5).
-- ---------------------------------------------------------------------------------------

create table if not exists platform.organizations(
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan text not null default 'free',
  plan_limits jsonb,
  billing jsonb,
  access_version bigint not null default 1,   -- raised when membership of the organization changes
  created_at timestamptz not null default now());

create table if not exists platform.org_members(
  org_id uuid not null references platform.organizations on delete cascade,
  user_id text not null,
  role text not null check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id));
create index if not exists org_members_user on platform.org_members(user_id);

create table if not exists platform.workspaces(
  id uuid primary key,
  org_id uuid not null references platform.organizations,
  name text not null,
  schema_name text not null unique,
  db_role text not null unique,
  access_version bigint not null default 1,
  schema_version bigint not null default 1,
  home_version bigint not null default 1,
  chatgpt_data_max text not null default 'edit' check (chatgpt_data_max in ('edit', 'view', 'blocked')),
  chatgpt_apps_max text not null default 'edit' check (chatgpt_apps_max in ('edit', 'view', 'blocked')),
  claude_data_max text not null default 'edit' check (claude_data_max in ('edit', 'view', 'blocked')),
  claude_apps_max text not null default 'edit' check (claude_apps_max in ('edit', 'view', 'blocked')),
  archived_at timestamptz,
  created_at timestamptz not null default now());
create index if not exists workspaces_org on platform.workspaces(org_id);

create table if not exists platform.org_audit(
  seq bigint generated always as identity primary key,
  at timestamptz not null default now(),
  org_id uuid not null,
  request_id uuid, user_id text, principal text,
  action text not null,
  detail jsonb,
  "authorization" jsonb);
create index if not exists org_audit_org on platform.org_audit(org_id, at desc);

-- ---------------------------------------------------------------------------------------
-- Workspace-owned tables. Each carries workspace_id; a child references its parent by
-- (workspace_id, id), so no row can point into another workspace. Row security is
-- switched on for all of them at the end of this file.
-- ---------------------------------------------------------------------------------------

create table if not exists platform.workspace_members(
  workspace_id uuid not null references platform.workspaces on delete cascade,
  user_id text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id));
create index if not exists workspace_members_user on platform.workspace_members(user_id);

create table if not exists platform.assistant_limits(
  workspace_id uuid not null references platform.workspaces on delete cascade,
  user_id text not null,
  assistant text not null check (assistant in ('chatgpt', 'claude')),
  data_level text not null default 'edit' check (data_level in ('edit', 'view', 'blocked')),
  apps_level text not null default 'edit' check (apps_level in ('edit', 'view', 'blocked')),
  primary key (workspace_id, user_id, assistant));

create table if not exists platform.projects(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references platform.workspaces on delete cascade,
  name text not null,
  archived_at timestamptz,
  version integer not null default 1,
  unique (workspace_id, id));

create table if not exists platform.apps(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references platform.workspaces on delete cascade,
  project_id uuid,
  name text not null,
  kind text not null default 'code' check (kind in ('code', 'tracker', 'form', 'visualization')),
  runtime text not null default 'native' check (runtime in ('native', 'compat-v2', 'standard')),
  scope text not null default 'workspace' check (scope in ('workspace', 'project')),
  current_version_id uuid,
  team_default_role text not null default 'editor' check (team_default_role in ('editor', 'viewer', 'none')),
  template_id text, template_version text,
  archived_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, project_id) references platform.projects(workspace_id, id));
create index if not exists apps_workspace on platform.apps(workspace_id);

create table if not exists platform.app_members(
  workspace_id uuid not null,
  app_id uuid not null,
  user_id text not null,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  granted_by text,
  granted_at timestamptz not null default now(),
  primary key (app_id, user_id),
  foreign key (workspace_id, app_id) references platform.apps(workspace_id, id) on delete cascade);
create index if not exists app_members_workspace_user on platform.app_members(workspace_id, user_id);

create table if not exists platform.app_shares(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  app_id uuid not null,
  kind text not null check (kind in ('guest', 'link')),
  email text,
  token_hash text,
  mode text not null default 'viewer' check (mode in ('viewer', 'editor')),
  expires_at timestamptz,
  revoked_at timestamptz,
  accepted_by text,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, app_id) references platform.apps(workspace_id, id) on delete cascade);
create index if not exists app_shares_app on platform.app_shares(workspace_id, app_id);

-- The catalog: the description of every workspace table.
create table if not exists platform.tables(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references platform.workspaces on delete cascade,
  key text not null,
  label text not null,
  physical_name text not null,         -- 't_' and 16 hex characters, never reused
  origin_app_id uuid,                  -- an app's own table follows the role on that app
  searchable uuid[] not null default '{}',
  row_count bigint not null default 0, -- kept by the write path for control-plane screens
  indexes jsonb,                       -- field keys of each index added by an explicit step (6.4)
  archived_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (workspace_id, key),
  unique (workspace_id, id),
  unique (workspace_id, physical_name),
  foreign key (workspace_id, origin_app_id) references platform.apps(workspace_id, id));
alter table platform.tables add column if not exists indexes jsonb;

create table if not exists platform.columns(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  table_id uuid not null,
  key text not null,
  label text not null,
  physical_name text not null,         -- 'c_' and 12 hex characters, never reused
  kind text not null check (kind in ('text', 'number', 'money', 'date', 'boolean', 'select', 'relationship', 'person', 'document', 'table', 'field')),
  multiple boolean not null default false,
  required boolean not null default false,
  unique_key boolean not null default false,
  choices jsonb,
  target_table_id uuid,
  derivation jsonb,
  renderer jsonb,
  settings jsonb,                      -- validation rules carried with the field (range, format, normalise)
  position integer not null default 0,
  archived_at timestamptz,
  aliases text[] not null default '{}',
  unique (table_id, key),
  unique (workspace_id, id),
  foreign key (workspace_id, table_id) references platform.tables(workspace_id, id) on delete cascade,
  foreign key (workspace_id, target_table_id) references platform.tables(workspace_id, id));
create index if not exists columns_workspace on platform.columns(workspace_id, table_id);

create table if not exists platform.table_access(
  workspace_id uuid not null references platform.workspaces on delete cascade,
  table_id uuid,                       -- null: every table that is not an app's own
  subject_kind text not null check (subject_kind in ('team', 'user')),
  user_id text,
  level text not null check (level in ('none', 'view', 'edit')),
  check ((subject_kind = 'user') = (user_id is not null)),
  foreign key (workspace_id, table_id) references platform.tables(workspace_id, id) on delete cascade);
create unique index if not exists table_access_subject on platform.table_access(
  workspace_id, coalesce(table_id, '00000000-0000-0000-0000-000000000000'::uuid), subject_kind, coalesce(user_id, ''));

create table if not exists platform.app_bindings(
  workspace_id uuid not null,
  app_id uuid not null,
  role text not null,                  -- the name the app's manifest gives the table
  table_id uuid not null,
  primary key (app_id, role),
  foreign key (workspace_id, app_id) references platform.apps(workspace_id, id) on delete cascade,
  foreign key (workspace_id, table_id) references platform.tables(workspace_id, id));
create index if not exists app_bindings_workspace on platform.app_bindings(workspace_id);

create table if not exists platform.app_binding_columns(
  workspace_id uuid not null,
  app_id uuid not null,
  role text not null,
  field text not null,                 -- the key the app uses for the column
  column_id uuid not null,
  mode text not null check (mode in ('read', 'write')),
  primary key (app_id, role, field),
  foreign key (app_id, role) references platform.app_bindings(app_id, role) on delete cascade,
  foreign key (workspace_id, column_id) references platform.columns(workspace_id, id));
create index if not exists app_binding_columns_workspace on platform.app_binding_columns(workspace_id);

-- Idempotency keys of writes (7.3). The stored result holds ids and versions, never values.
create table if not exists platform.request_keys(
  workspace_id uuid not null references platform.workspaces on delete cascade,
  user_id text not null,
  scope text not null,                 -- principal, app and grant the key was used in
  key text not null,
  digest text not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id, scope, key));
create index if not exists request_keys_created on platform.request_keys(created_at);

-- ---------------------------------------------------------------------------------------
-- Request functions (7.1). They read their arguments from the transaction setting
-- platform.args, which the values message of a request sets.
-- ---------------------------------------------------------------------------------------

create or replace function platform.args() returns jsonb language sql stable as
$$ select current_setting('platform.args')::jsonb $$;

-- Opens a workspace request. Never waits: a schema change in progress refuses it at once.
-- Its last step switches to the workspace's database role for the rest of the transaction.
create or replace function platform.begin_request() returns bigint language plpgsql as $$
declare
  a jsonb := current_setting('platform.args')::jsonb;
  w platform.workspaces;
  org_version bigint;
  org_role text;
  rev bigint;
begin
  if not pg_try_advisory_xact_lock_shared(hashtextextended(a->>'workspace', 0)) then
    raise exception 'schema change in progress' using errcode = 'PV004';
  end if;
  select * into w from platform.workspaces where id = (a->>'workspace')::uuid;
  if not found then raise exception 'workspace not found' using errcode = 'PV013'; end if;
  select access_version into org_version from platform.organizations where id = w.org_id;
  if ((a->>'accessVersion') is not null and w.access_version + org_version <> (a->>'accessVersion')::bigint)
     or ((a->>'schemaVersion') is not null and w.schema_version <> (a->>'schemaVersion')::bigint) then
    raise exception 'stale % %', w.access_version + org_version, w.schema_version using errcode = 'PV001';
  end if;
  if w.archived_at is not null and coalesce((a->>'write')::boolean, false) then
    raise exception 'workspace archived' using errcode = 'PV002';
  end if;
  select role into org_role from platform.org_members where org_id = w.org_id and user_id = a->>'user';
  perform set_config('search_path', w.schema_name || ', pg_temp', true);
  perform set_config('lock_timeout', '3000', true);
  perform set_config('platform.deadline',
    (clock_timestamp() + make_interval(secs => coalesce((a->>'budgetMs')::numeric, 15000) / 1000.0))::text, true);
  perform set_config('platform.workspaces', '{' || w.id::text || '}', true);
  perform set_config('platform.workspace', w.id::text, true);
  perform set_config('platform.org_role', coalesce(org_role, ''), true);
  perform set_config('platform.user', coalesce(a->>'user', ''), true);
  perform set_config('platform.principal', coalesce(a->>'principal', ''), true);
  perform set_config('platform.app', coalesce(a->>'app', ''), true);
  perform set_config('platform.request', coalesce(a->>'request', ''), true);
  execute format('select coalesce(sum(rev), 0) from %I._rev', w.schema_name) into rev;
  perform set_config('role', w.db_role, true);
  return rev;
end $$;

-- What a request may know of its own workspace row. Workspace roles have no privilege on
-- platform.workspaces or on the organization tables; this is their one view of them.
create or replace function platform.request_workspace() returns jsonb
language sql stable security definer set search_path = platform, pg_temp as $$
  select jsonb_build_object(
    'id', w.id, 'orgId', w.org_id, 'name', w.name,
    'accessVersion', w.access_version + o.access_version, 'schemaVersion', w.schema_version, 'homeVersion', w.home_version,
    'archived', w.archived_at is not null,
    'orgRole', nullif(current_setting('platform.org_role', true), ''),
    'maxima', jsonb_build_object(
      'chatgpt', jsonb_build_object('data', w.chatgpt_data_max, 'apps', w.chatgpt_apps_max),
      'claude', jsonb_build_object('data', w.claude_data_max, 'apps', w.claude_apps_max)))
  from platform.workspaces w join platform.organizations o on o.id = w.org_id
  where w.id = nullif(current_setting('platform.workspace', true), '')::uuid
$$;

-- Opens a control-plane request (9.5): platform tables only, no workspace schema, no role
-- switch. The list of workspaces comes from the signed-in person's own memberships, never
-- from an argument.
create or replace function platform.begin_control_request() returns integer language plpgsql as $$
declare
  a jsonb := current_setting('platform.args')::jsonb;
  ids uuid[];
begin
  perform set_config('platform.user', coalesce(a->>'user', ''), true);
  perform set_config('platform.principal', coalesce(a->>'principal', ''), true);
  perform set_config('platform.request', coalesce(a->>'request', ''), true);
  perform set_config('platform.lookup', coalesce(a->>'user', ''), true);
  select coalesce(array_agg(id), '{}') into ids from (
    select w.id from platform.workspaces w
      join platform.org_members m on m.org_id = w.org_id and m.user_id = a->>'user' and m.role = 'owner'
    union
    select wm.workspace_id from platform.workspace_members wm
      join platform.workspaces w on w.id = wm.workspace_id
      join platform.org_members m on m.org_id = w.org_id and m.user_id = wm.user_id
    where wm.user_id = a->>'user') s;
  perform set_config('platform.lookup', '', true);
  perform set_config('platform.workspaces', ids::text, true);
  perform set_config('lock_timeout', '3000', true);
  perform set_config('platform.deadline',
    (clock_timestamp() + make_interval(secs => coalesce((a->>'budgetMs')::numeric, 15000) / 1000.0))::text, true);
  return coalesce(array_length(ids, 1), 0);
end $$;

-- The request deadline: statement_timeout becomes the time left, PV008 when none is left.
create or replace function platform.tick() returns void language plpgsql as $$
declare left_ms int := (extract(epoch from current_setting('platform.deadline')::timestamptz - clock_timestamp()) * 1000)::int;
begin
  if left_ms <= 0 then raise exception 'request deadline passed' using errcode = 'PV008'; end if;
  perform set_config('statement_timeout', left_ms::text, true);
end $$;

-- A save applies completely or not at all (8.2 step 5).
create or replace function platform.require_rows(changed bigint, expected bigint) returns bigint language plpgsql as $$
begin
  if changed <> expected then raise exception 'changed % of %', changed, expected using errcode = 'PV003'; end if;
  return changed;
end $$;

-- Raises PV009 with the field key and no value when a unique value is already taken (8.2 step 6).
create or replace function platform.require_unique(taken boolean, field text) returns boolean language plpgsql as $$
begin
  if taken then raise exception '%', field using errcode = 'PV009'; end if;
  return true;
end $$;

-- People named in a record must belong to the workspace's organization (as today).
create or replace function platform.require_people(ids text[]) returns boolean
language plpgsql stable security definer set search_path = platform, pg_temp as $$
begin
  if exists (select 1 from unnest(ids) u(id) where not exists (
      select 1 from platform.org_members m join platform.workspaces w on w.org_id = m.org_id
      where w.id = nullif(current_setting('platform.workspace', true), '')::uuid and m.user_id = u.id)) then
    raise exception 'a person is not a member' using errcode = 'PV012';
  end if;
  return true;
end $$;

-- Claims the idempotency key of a write (7.3). PV005: a replay. PV006: the key was used
-- for another payload. A duplicate that arrives while the first is running waits on the
-- primary key until the first commits.
create or replace function platform.claim_request_key() returns boolean language plpgsql as $$
declare
  a jsonb := current_setting('platform.args')::jsonb;
  k jsonb := a->'requestKey';
  seen text;
begin
  if k is null then return false; end if;
  begin
    insert into platform.request_keys(workspace_id, user_id, scope, key, digest)
    values ((a->>'workspace')::uuid, coalesce(a->>'user', ''), k->>'scope', k->>'key', k->>'digest');
    return true;
  exception when unique_violation then
    select digest into seen from platform.request_keys
      where workspace_id = (a->>'workspace')::uuid and user_id = coalesce(a->>'user', '') and scope = k->>'scope' and key = k->>'key';
    if seen = k->>'digest' then raise exception 'replay' using errcode = 'PV005'; end if;
    raise exception 'key reused' using errcode = 'PV006';
  end;
end $$;

-- ---------------------------------------------------------------------------------------
-- Access versions (9.3). Triggers, not application code, raise the counters: a change to
-- any table that feeds the access snapshot changes the version in the same transaction.
-- ---------------------------------------------------------------------------------------

-- For tables with workspace_id. With arguments: only when one of the named columns changed.
create or replace function platform.raise_access_version() returns trigger
language plpgsql security definer set search_path = platform, pg_temp as $$
declare ids uuid[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct workspace_id) into ids from new_rows;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct workspace_id) into ids from old_rows;
  elsif tg_nargs = 0 then
    select array_agg(distinct workspace_id) into ids from (select workspace_id from new_rows union select workspace_id from old_rows) s;
  else
    execute format('select array_agg(distinct n.workspace_id) from new_rows n join old_rows o on o.id = n.id where (%s) is distinct from (%s)',
      (select string_agg(format('n.%I', c), ', ') from unnest(tg_argv) c),
      (select string_agg(format('o.%I', c), ', ') from unnest(tg_argv) c)) into ids;
  end if;
  if ids is not null then
    update platform.workspaces set access_version = access_version + 1 where id = any(ids);
  end if;
  return null;
end $$;

create or replace function platform.raise_org_access_version() returns trigger
language plpgsql security definer set search_path = platform, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    update platform.organizations set access_version = access_version + 1 where id in (select org_id from new_rows);
  elsif tg_op = 'DELETE' then
    update platform.organizations set access_version = access_version + 1 where id in (select org_id from old_rows);
  else
    update platform.organizations set access_version = access_version + 1
      where id in (select org_id from new_rows union select org_id from old_rows);
  end if;
  return null;
end $$;

-- The workspace's own columns that feed the snapshot.
create or replace function platform.raise_own_access_version() returns trigger language plpgsql as $$
begin
  if (new.archived_at, new.chatgpt_data_max, new.chatgpt_apps_max, new.claude_data_max, new.claude_apps_max)
     is distinct from (old.archived_at, old.chatgpt_data_max, old.chatgpt_apps_max, old.claude_data_max, old.claude_apps_max) then
    new.access_version := old.access_version + 1;
  end if;
  return new;
end $$;

-- Creates the three statement triggers on one access table, once.
create or replace function platform.watch_access(target text, variadic watched text[] default '{}') returns void language plpgsql as $$
declare arguments text := coalesce((select string_agg(quote_literal(c), ', ') from unnest(watched) c), '');
begin
  if exists (select 1 from pg_trigger where tgrelid = ('platform.' || target)::regclass and tgname = 'access_version_insert') then return; end if;
  execute format('create trigger access_version_insert after insert on platform.%I referencing new table as new_rows for each statement execute function platform.raise_access_version()', target);
  execute format('create trigger access_version_update after update on platform.%I referencing old table as old_rows new table as new_rows for each statement execute function platform.raise_access_version(%s)', target, arguments);
  execute format('create trigger access_version_delete after delete on platform.%I referencing old table as old_rows for each statement execute function platform.raise_access_version()', target);
end $$;

select platform.watch_access('workspace_members');
select platform.watch_access('assistant_limits');
select platform.watch_access('app_members');
select platform.watch_access('app_shares');
select platform.watch_access('table_access');
select platform.watch_access('app_bindings');
select platform.watch_access('app_binding_columns');
select platform.watch_access('apps', 'team_default_role', 'archived_at', 'project_id', 'scope');
select platform.watch_access('projects', 'archived_at');
select platform.watch_access('tables', 'origin_app_id', 'archived_at');

do $$ begin
  if not exists (select 1 from pg_trigger where tgrelid = 'platform.org_members'::regclass and tgname = 'access_version_insert') then
    create trigger access_version_insert after insert on platform.org_members referencing new table as new_rows for each statement execute function platform.raise_org_access_version();
    create trigger access_version_update after update on platform.org_members referencing old table as old_rows new table as new_rows for each statement execute function platform.raise_org_access_version();
    create trigger access_version_delete after delete on platform.org_members referencing old table as old_rows for each statement execute function platform.raise_org_access_version();
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'platform.workspaces'::regclass and tgname = 'access_version_own') then
    create trigger access_version_own before update on platform.workspaces for each row execute function platform.raise_own_access_version();
  end if;
end $$;

-- ---------------------------------------------------------------------------------------
-- The workspace log (10.2). One insert for all rows of a statement; a change without an
-- actor is refused; the log itself cannot be changed.
-- ---------------------------------------------------------------------------------------

-- For workspace tables (t_...). The argument is the catalog id of the table. Changed
-- fields are recorded under their physical column name; the reader maps them to the
-- fields of today through the catalog. detail.v is the version the change produced, which
-- lets a stale save find what changed since the version it was based on (8.2 step 5).
create or replace function platform.audit_rows() returns trigger language plpgsql as $$
declare
  principal text := current_setting('platform.principal', true);
  head text;
begin
  if principal is null or principal = '' then
    raise exception 'a change without an actor is refused' using errcode = 'PV010';
  end if;
  head := format('insert into %I._audit(request_id, user_id, principal, app_id, action, table_id, row_id, changes, detail) select %L::uuid, %L, %L, %L::uuid, ',
    tg_table_schema, nullif(current_setting('platform.request', true), ''), nullif(current_setting('platform.user', true), ''), principal,
    nullif(current_setting('platform.app', true), ''));
  if tg_op = 'INSERT' then
    execute head || format($f$'row.insert', %L::uuid, n.id,
      (select jsonb_object_agg(e.key, jsonb_build_array(null, platform.audit_value(e.value))) from jsonb_each(to_jsonb(n)) e where e.key like 'c\_%%' and e.value <> 'null'::jsonb),
      jsonb_build_object('v', n._version)
      from new_rows n$f$, tg_argv[0]);
  elsif tg_op = 'UPDATE' then
    execute head || format($f$case when o._archived_at is null and n._archived_at is not null then 'row.archive'
        when o._archived_at is not null and n._archived_at is null then 'row.restore' else 'row.update' end, %L::uuid, n.id,
      (select jsonb_object_agg(e.key, jsonb_build_array(platform.audit_value(j.old -> e.key), platform.audit_value(e.value))) from jsonb_each(j.new) e
        where e.key like 'c\_%%' and (j.old -> e.key) is distinct from e.value),
      jsonb_build_object('v', n._version)
      from old_rows o join new_rows n on n.id = o.id, lateral (select to_jsonb(o) as old, to_jsonb(n) as new) j$f$, tg_argv[0]);
  else
    execute head || format($f$'row.delete', %L::uuid, o.id,
      (select jsonb_object_agg(e.key, jsonb_build_array(platform.audit_value(e.value), null)) from jsonb_each(to_jsonb(o)) e where e.key like 'c\_%%' and e.value <> 'null'::jsonb),
      jsonb_build_object('v', o._version)
      from old_rows o$f$, tg_argv[0]);
  end if;
  return null;
end $$;

-- A text value above 64 KB is stored as its hash and its first 8 KB (10.2).
create or replace function platform.audit_value(v jsonb) returns jsonb language sql immutable as $$
  select case when jsonb_typeof(v) = 'string' and octet_length(v #>> '{}') > 65536
    then jsonb_build_object('truncated', true, 'sha256', encode(sha256(convert_to(v #>> '{}', 'UTF8')), 'hex'), 'start', left(v #>> '{}', 8192))
    else v end
$$;

-- For link tables (l_...). Arguments: the catalog id of the source table and the physical
-- name of the relationship field. One log row per source row and statement, with the ids
-- added or removed. Replacing a list is a delete and an insert in one statement and each
-- fires on its own, so neither knows the whole list; the reader joins the rows of a request.
create or replace function platform.audit_links() returns trigger language plpgsql as $$
declare principal text := current_setting('platform.principal', true);
begin
  if principal is null or principal = '' then
    raise exception 'a change without an actor is refused' using errcode = 'PV010';
  end if;
  execute format($f$
    insert into %1$I._audit(request_id, user_id, principal, app_id, action, table_id, row_id, changes)
    select %2$L::uuid, %3$L, %4$L, %5$L::uuid, 'row.update', %6$L::uuid, c.source_id,
      jsonb_build_object(%7$L, jsonb_build_object(%8$L, jsonb_agg(c.target_id order by c.target_id)))
    from %9$I c group by c.source_id$f$,
    tg_table_schema, nullif(current_setting('platform.request', true), ''), nullif(current_setting('platform.user', true), ''), principal,
    nullif(current_setting('platform.app', true), ''), tg_argv[0], tg_argv[1],
    case when tg_op = 'INSERT' then 'added' else 'removed' end, case when tg_op = 'INSERT' then 'new_rows' else 'old_rows' end);
  return null;
end $$;

-- For _project_rows: one log row per record, with the project ids before and after.
create or replace function platform.audit_project_rows() returns trigger language plpgsql as $$
declare principal text := current_setting('platform.principal', true);
begin
  if principal is null or principal = '' then
    raise exception 'a change without an actor is refused' using errcode = 'PV010';
  end if;
  if tg_op = 'INSERT' then
    execute format($f$insert into %1$I._audit(request_id, user_id, principal, app_id, action, table_id, row_id, detail)
      select %2$L::uuid, %3$L, %4$L, %5$L::uuid, 'row.project', n.table_id, n.row_id, jsonb_build_object('added', jsonb_agg(n.project_id))
      from new_rows n group by n.table_id, n.row_id$f$,
      tg_table_schema, nullif(current_setting('platform.request', true), ''), nullif(current_setting('platform.user', true), ''), principal, nullif(current_setting('platform.app', true), ''));
  else
    execute format($f$insert into %1$I._audit(request_id, user_id, principal, app_id, action, table_id, row_id, detail)
      select %2$L::uuid, %3$L, %4$L, %5$L::uuid, 'row.project', o.table_id, o.row_id, jsonb_build_object('removed', jsonb_agg(o.project_id))
      from old_rows o group by o.table_id, o.row_id$f$,
      tg_table_schema, nullif(current_setting('platform.request', true), ''), nullif(current_setting('platform.user', true), ''), principal, nullif(current_setting('platform.app', true), ''));
  end if;
  return null;
end $$;

create or replace function platform.audit_frozen() returns trigger language plpgsql as $$
begin raise exception 'the log cannot be changed' using errcode = 'PV011'; end $$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgrelid = 'platform.org_audit'::regclass and tgname = 'frozen') then
    create trigger frozen before update or delete on platform.org_audit for each statement execute function platform.audit_frozen();
  end if;
end $$;

-- ---------------------------------------------------------------------------------------
-- Row security and grants (9.5). Every platform table with a workspace_id column gets
-- forced row security with one policy, and is granted to the role every workspace role is
-- a member of. A table added later is covered by applying this file again.
-- ---------------------------------------------------------------------------------------

create or replace function platform.visible_workspaces() returns uuid[] language sql stable as
$$ select nullif(current_setting('platform.workspaces', true), '')::uuid[] $$;

do $$
declare t record;
begin
  if not exists (select 1 from pg_roles where rolname = 'platform_workspace') then
    create role platform_workspace nologin;
  end if;
  if not has_schema_privilege('platform_workspace', 'platform', 'usage') then
    grant usage on schema platform to platform_workspace;
  end if;
  -- Each step is taken only where it is missing: switching row security on locks the
  -- table, and this file is applied while the service runs.
  for t in
    select c.oid, c.relname, c.relrowsecurity and c.relforcerowsecurity as secured from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'platform' and c.relkind = 'r'
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
  loop
    if not t.secured then
      execute format('alter table platform.%I enable row level security', t.relname);
      execute format('alter table platform.%I force row level security', t.relname);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'platform' and tablename = t.relname and policyname = 'workspace') then
      execute format('create policy workspace on platform.%I using (workspace_id = any(platform.visible_workspaces())) with check (workspace_id = any(platform.visible_workspaces()))', t.relname);
    end if;
    if not has_table_privilege('platform_workspace', t.oid, 'select, insert, update, delete') then
      execute format('grant select, insert, update, delete on platform.%I to platform_workspace', t.relname);
    end if;
  end loop;
  -- A person's own membership rows, for begin_control_request only: it must find the
  -- workspaces of a person before it can set the list the policy above compares against.
  if not exists (select 1 from pg_policies where schemaname = 'platform' and tablename = 'workspace_members' and policyname = 'own_membership') then
    create policy own_membership on platform.workspace_members for select
      using (user_id = nullif(current_setting('platform.lookup', true), ''));
  end if;
end $$;
