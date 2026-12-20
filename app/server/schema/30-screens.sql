-- TrialAgents Platform: what the screens of phase 2 need beside the data core. Applied
-- after 20-account.sql (see 10-core.sql for the rules of these files).

-- Projects carry a description and their creation time (list_workspace_projects).
alter table platform.projects add column if not exists description text not null default '';
alter table platform.projects add column if not exists created_at timestamptz not null default now();
alter table platform.apps add column if not exists description text not null default '';
alter table platform.apps add column if not exists created_by text;
alter table platform.apps add column if not exists updated_at timestamptz not null default now();

-- ---------------------------------------------------------------------------------------
-- The Home revision (check_account_home, Appendix A §1 item 11): workspaces.home_version
-- rises with every change to a project or an app, so the 30-second re-check reads counters
-- and nothing else. Access changes are covered by access_version.
-- ---------------------------------------------------------------------------------------

create or replace function platform.raise_home_version() returns trigger
language plpgsql security definer set search_path = platform, pg_temp as $$
declare ids uuid[];
begin
  if tg_op = 'INSERT' then select array_agg(distinct workspace_id) into ids from new_rows;
  elsif tg_op = 'DELETE' then select array_agg(distinct workspace_id) into ids from old_rows;
  else select array_agg(distinct workspace_id) into ids from new_rows;
  end if;
  if ids is not null then update platform.workspaces set home_version = home_version + 1 where id = any(ids); end if;
  return null;
end $$;

do $$ declare target text; begin
  foreach target in array array['projects', 'apps'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('platform.' || target)::regclass and tgname = 'home_version_insert') then
      execute format('create trigger home_version_insert after insert on platform.%I referencing new table as new_rows for each statement execute function platform.raise_home_version()', target);
      execute format('create trigger home_version_update after update on platform.%I referencing new table as new_rows for each statement execute function platform.raise_home_version()', target);
      execute format('create trigger home_version_delete after delete on platform.%I referencing old table as old_rows for each statement execute function platform.raise_home_version()', target);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------
-- The log of everything that is not a row change (10.2): schema, access, app, connector,
-- email and exchange events are written through this one function, in the transaction of
-- the change. Inside a workspace request the search path is the workspace's schema, so
-- _audit is the workspace's own log. The actor comes from the request, never from an
-- argument.
-- ---------------------------------------------------------------------------------------

create or replace function platform.log(action text, detail jsonb default null, app uuid default null, about_table uuid default null, about_row uuid default null, how jsonb default null)
returns bigint language plpgsql as $$
declare n bigint;
begin
  if coalesce(current_setting('platform.user', true), '') = '' and coalesce(current_setting('platform.principal', true), '') <> 'system' then
    raise exception 'a log entry needs an actor' using errcode = 'PV010';
  end if;
  insert into _audit(request_id, user_id, principal, app_id, action, table_id, row_id, detail, "authorization")
  values (nullif(current_setting('platform.request', true), '')::uuid, nullif(current_setting('platform.user', true), ''), current_setting('platform.principal', true),
          coalesce(app, nullif(current_setting('platform.app', true), '')::uuid), action, about_table, about_row, detail,
          coalesce(how, jsonb_build_object('kind', 'direct')))
  returning seq into n;
  return n;
end $$;

-- An optimistic version check inside a statement: PV015 `not_found` when the row is gone,
-- `stale_version` when it changed since the caller read it.
create or replace function platform.require_version(is_now integer, expected integer) returns boolean language plpgsql as $$
begin
  if is_now is null then raise exception 'not_found' using errcode = 'PV015'; end if;
  if expected is not null and is_now <> expected then raise exception 'stale_version' using errcode = 'PV015'; end if;
  return true;
end $$;
