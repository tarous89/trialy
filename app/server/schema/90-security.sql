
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
