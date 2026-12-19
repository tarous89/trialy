-- TrialAgents Platform: what Home, the apps list and the archive need beside 30-screens.sql.
-- Applied after it and before 90-security.sql (see 10-core.sql for the rules of these files).

-- Where an app sits on Home has its own counter: moving an app between projects
-- (move_tool) is organization only and never changes the app's own version, so a move
-- cannot make an open editor of that app stale.
alter table platform.apps add column if not exists placement_version integer not null default 0;
alter table platform.apps add column if not exists archived_by text;

-- Permanent deletion (delete_archived_item) leaves a tombstone: the log keeps pointing at
-- the app, the table or the field, and history can still name it. A row with deleted_at is
-- in no list and cannot be restored.
alter table platform.apps add column if not exists deleted_at timestamptz;
alter table platform.tables add column if not exists deleted_at timestamptz;
alter table platform.columns add column if not exists deleted_at timestamptz;

-- The archive lists read archived rows only.
create index if not exists apps_archived on platform.apps(workspace_id) where archived_at is not null and deleted_at is null;

-- ---------------------------------------------------------------------------------------
-- The Home revision (check_account_home). One text per person and principal over the
-- counters of every workspace they reach: a change to a project or an app raises
-- home_version (30-screens.sql), a change to what the person may see raises one of the two
-- access counters (10-core.sql, 9.3). The 30-second re-check reads these counters and
-- nothing else; read_account_home answers the same text, so the interface reloads Home
-- exactly when the two differ.
-- ---------------------------------------------------------------------------------------

create or replace function platform.home_revision() returns text
language sql stable as $$
  select encode(sha256(convert_to(
    coalesce(current_setting('platform.user', true), '') || '|' || coalesce(current_setting('platform.principal', true), '') || '|' ||
    coalesce(string_agg(w.id::text || ':' || w.home_version || ':' || w.access_version || ':' || o.access_version || ':' || (w.archived_at is not null)::text || ':' || w.name,
      ',' order by w.id), ''), 'UTF8')), 'hex')
  from platform.workspaces w join platform.organizations o on o.id = w.org_id
  where w.id = any(platform.visible_workspaces())
$$;

-- ---------------------------------------------------------------------------------------
-- The catalog a request is compiled against (catalog/load.ts) is cached by schema_version
-- and holds the apps with their project, scope, archived state and bindings. Changes to
-- those rows are not schema changes, so nothing raised the counter and a server kept
-- compiling against the app as it was (an archived app, the project of a moved app with
-- project scope, the bindings of a deleted one). As with the access counters (9.3),
-- triggers raise it, in the transaction of the change; begin_request then refuses the old
-- catalog (PV001) and it is loaded again. A tombstone on a table or a field does the same.
-- ---------------------------------------------------------------------------------------

create or replace function platform.raise_schema_version() returns trigger
language plpgsql security definer set search_path = platform, pg_temp as $$
declare ids uuid[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct workspace_id) into ids from new_rows;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct workspace_id) into ids from old_rows;
  elsif tg_nargs = 0 then
    select array_agg(distinct workspace_id) into ids from new_rows;
  else
    execute format('select array_agg(distinct n.workspace_id) from new_rows n join old_rows o on o.id = n.id where (%s) is distinct from (%s)',
      (select string_agg(format('n.%I', c), ', ') from unnest(tg_argv) c),
      (select string_agg(format('o.%I', c), ', ') from unnest(tg_argv) c)) into ids;
  end if;
  if ids is not null then
    update platform.workspaces set schema_version = schema_version + 1 where id = any(ids);
  end if;
  return null;
end $$;

do $$ declare target text; begin
  foreach target in array array['apps', 'app_bindings', 'app_binding_columns'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('platform.' || target)::regclass and tgname = 'schema_version_insert') then
      execute format('create trigger schema_version_insert after insert on platform.%I referencing new table as new_rows for each statement execute function platform.raise_schema_version()', target);
      execute format('create trigger schema_version_delete after delete on platform.%I referencing old table as old_rows for each statement execute function platform.raise_schema_version()', target);
      execute format('create trigger schema_version_update after update on platform.%I referencing old table as old_rows new table as new_rows for each statement execute function platform.raise_schema_version(%s)',
        target, case when target = 'apps' then $a$'name', 'project_id', 'scope', 'archived_at', 'deleted_at'$a$ else '' end);
    end if;
  end loop;
  -- Tables and fields change through the schema tools, which raise the counter themselves;
  -- only the tombstone of a permanent deletion is written outside them.
  foreach target in array array['tables', 'columns'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('platform.' || target)::regclass and tgname = 'schema_version_update') then
      execute format('create trigger schema_version_update after update on platform.%I referencing old table as old_rows new table as new_rows for each statement execute function platform.raise_schema_version(%L)', target, 'deleted_at');
    end if;
  end loop;
end $$;
