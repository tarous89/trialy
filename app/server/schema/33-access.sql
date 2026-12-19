-- TrialAgents Platform: what the Access screens need beside the core (9.1; Appendix C §D).
-- Applied after 30-screens.sql and before 90-security.sql, which gives every table with a
-- workspace_id its row policy and its grants.
--
-- The tables that decide access (workspace_members, app_members, app_shares, table_access,
-- assistant_limits, the four maximum columns) are in 10-core.sql, and so are the triggers
-- that raise the access version when one of them changes (9.3). Nothing here adds a rule.

-- ---------------------------------------------------------------------------------------
-- Access requests (decision A5): a team member who cannot open an app, or can only view
-- it, asks for Viewer or Editor. Whoever may grant the role answers; the first answer
-- counts. A request decides nothing by itself, so the table does not feed the snapshot.
-- ---------------------------------------------------------------------------------------

create table if not exists platform.app_access_requests(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  app_id uuid not null,
  user_id text not null,
  requested_role text not null check (requested_role in ('viewer', 'editor')),
  note text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, app_id) references platform.apps(workspace_id, id) on delete cascade);
-- one open request per person and app
create unique index if not exists app_access_requests_pending on platform.app_access_requests(app_id, user_id) where status = 'pending';
create index if not exists app_access_requests_app on platform.app_access_requests(workspace_id, app_id, created_at);

-- ---------------------------------------------------------------------------------------
-- The organization's maximum for an assistant (9.1 rule 5). The four columns live on
-- platform.workspaces, which no workspace role may touch (B12); this function is the one
-- way a request changes them. It decides for itself who may: an organization owner acting
-- as a person, as begin_request recorded them. A null level keeps what is set. The
-- workspace's own trigger raises the access version when a level changed.
-- ---------------------------------------------------------------------------------------

create or replace function platform.set_assistant_maximum(which text, data text, apps text default null) returns jsonb
language plpgsql security definer set search_path = platform, pg_temp as $$
declare
  w uuid := nullif(current_setting('platform.workspace', true), '')::uuid;
  was jsonb;
  now_is jsonb;
begin
  if current_setting('platform.org_role', true) is distinct from 'owner' then raise exception 'owner_required' using errcode = 'PV015'; end if;
  if current_setting('platform.principal', true) is distinct from 'person' then raise exception 'human_required' using errcode = 'PV015'; end if;
  if which not in ('chatgpt', 'claude') or coalesce(data, 'edit') not in ('edit', 'view', 'blocked') or coalesce(apps, 'edit') not in ('edit', 'view', 'blocked') then
    raise exception 'invalid_input' using errcode = 'PV015';
  end if;
  select case which when 'chatgpt' then jsonb_build_object('data', chatgpt_data_max, 'apps', chatgpt_apps_max)
                    else jsonb_build_object('data', claude_data_max, 'apps', claude_apps_max) end
    into was from workspaces where id = w;
  if was is null then raise exception 'not_found' using errcode = 'PV015'; end if;
  now_is := jsonb_build_object('data', coalesce(data, was->>'data'), 'apps', coalesce(apps, was->>'apps'));
  if now_is <> was then
    update workspaces set
      chatgpt_data_max = case when which = 'chatgpt' then now_is->>'data' else chatgpt_data_max end,
      chatgpt_apps_max = case when which = 'chatgpt' then now_is->>'apps' else chatgpt_apps_max end,
      claude_data_max = case when which = 'claude' then now_is->>'data' else claude_data_max end,
      claude_apps_max = case when which = 'claude' then now_is->>'apps' else claude_apps_max end
    where id = w;
  end if;
  return jsonb_build_object('assistant', which, 'from', was, 'to', now_is, 'changed', now_is <> was);
end $$;
