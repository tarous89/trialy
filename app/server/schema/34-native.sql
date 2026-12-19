-- Native source is immutable. A version is live or in review only while pointed
-- to by its own app. Replacing a draft never changes the published pointer.
alter table platform.apps add column if not exists draft_version_id uuid;
create table if not exists platform.native_policy(
  workspace_id uuid primary key references platform.workspaces on delete cascade,
  enabled boolean not null default true
);
create table if not exists platform.app_blobs(
  workspace_id uuid not null references platform.workspaces on delete cascade,
  digest text not null,
  content text not null,
  primary key (workspace_id, digest),
  check (octet_length(content) <= 3145728 and digest = encode(sha256(convert_to(content,'UTF8')), 'hex'))
);
create table if not exists platform.app_versions(
  id uuid primary key,
  workspace_id uuid not null,
  app_id uuid not null,
  author text not null,
  created_at timestamptz not null default now(),
  manifest jsonb not null,
  source_digest text not null,
  document_digest text not null,
  foreign key (workspace_id, app_id) references platform.apps(workspace_id,id),
  foreign key (workspace_id, source_digest) references platform.app_blobs(workspace_id,digest),
  foreign key (workspace_id, document_digest) references platform.app_blobs(workspace_id,digest)
);
create index if not exists versions_by_app on platform.app_versions(workspace_id,app_id,created_at);
create table if not exists platform.app_state(
  workspace_id uuid not null, app_id uuid not null, user_id text not null,
  value jsonb not null check (octet_length(value::text) <= 4096),
  primary key (app_id,user_id),
  foreign key (workspace_id, app_id) references platform.apps(workspace_id,id)
);
create or replace function platform.immutable_app_source() returns trigger language plpgsql as $$
begin
  raise exception 'App versions and content are immutable' using errcode = 'PV015';
end $$;
do $$ declare t text;
begin
  foreach t in array array['app_versions','app_blobs'] loop
    if not exists(select 1 from pg_trigger where tgrelid = ('platform.' || t)::regclass and tgname = 'immutable_source') then
      execute format('create trigger immutable_source before update or delete on platform.%I for each row execute function platform.immutable_app_source()', t);
    end if;
  end loop;
end $$;

-- Runs in the same flight as every SDK call, including record reads and saves.
-- An open tab cannot continue to use a revoked or superseded version.
create or replace function platform.check_native() returns boolean language plpgsql as $$
declare j jsonb := platform.args(); a platform.apps; v uuid := (j->>'nativeVersion')::uuid;
begin
  if exists(select 1 from platform.native_policy where workspace_id=(j->>'workspace')::uuid and not enabled) then
    raise exception 'native_disabled' using errcode = 'PV015';
  end if;
  select * into a from platform.apps where workspace_id=(j->>'workspace')::uuid and id=(j->>'app')::uuid
    and runtime='native' and archived_at is null and deleted_at is null for share;
  if not found or v is null then raise exception 'not_found' using errcode = 'PV015'; end if;
  if v = a.draft_version_id then
    if not (j->>'nativeOwner')::boolean then raise exception 'not_found' using errcode = 'PV015'; end if;
    if (j->>'write')::boolean then raise exception 'draft_preview' using errcode = 'PV015'; end if;
  elsif v is distinct from a.current_version_id then
    raise exception 'stale_version' using errcode = 'PV015';
  end if;
  return true;
end $$;

create or replace function platform.write_native_draft() returns jsonb language plpgsql as $$
declare j jsonb := platform.args(); w uuid := (j->>'workspace')::uuid; aid uuid := (j->>'app')::uuid;
  vid uuid := (j->>'vid')::uuid; pid uuid := (j->>'project')::uuid; a platform.apps; b jsonb; f jsonb; bytes bigint;
begin
  if exists(select 1 from platform.native_policy where workspace_id=w and not enabled) then
    raise exception 'native_disabled' using errcode = 'PV015';
  end if;
  if (j->>'creating')::boolean then
    if pid is not null and not exists(select 1 from platform.projects where workspace_id=w and id=pid and archived_at is null) then
      raise exception 'not_found' using errcode = 'PV015';
    end if;
    perform platform.claim_app_slot();
    insert into platform.apps(workspace_id,id,project_id,name,scope,team_default_role,created_by,draft_version_id)
      values(w,aid,pid,j->>'name',j#>>'{manifest,scope}','none',j->>'user',vid) returning * into a;
    insert into platform.app_members(workspace_id,app_id,user_id,role,granted_by) values(w,aid,j->>'user','owner',j->>'user');
    for b in select * from jsonb_array_elements(j->'links') loop
      insert into platform.app_bindings(workspace_id,app_id,role,table_id) values(w,aid,b->>'role',(b->>'tableId')::uuid);
      for f in select * from jsonb_array_elements(b->'fields') loop
        insert into platform.app_binding_columns(workspace_id,app_id,role,field,column_id,mode)
          values(w,aid,b->>'role',f->>'field',(f->>'columnId')::uuid,f->>'mode');
      end loop;
    end loop;
  else
    update platform.apps set draft_version_id=vid,version=version+1,updated_at=now()
      where workspace_id=w and id=aid and runtime='native' and kind='code' and archived_at is null and deleted_at is null
        and version=(j->>'expected')::int returning * into a;
    if not found then raise exception 'stale_version' using errcode = 'PV015'; end if;
  end if;
  with added as (
    insert into platform.app_blobs(workspace_id,digest,content)
      values(w,j->>'sourceDigest',j->>'source'),(w,j->>'documentDigest',j->>'document')
      on conflict do nothing returning octet_length(content) as n
  ) select coalesce(sum(n),0) into bytes from added;
  if bytes>0 then perform platform.claim_storage(bytes); end if;
  insert into platform.app_versions(id,workspace_id,app_id,author,manifest,source_digest,document_digest)
    values(vid,w,aid,j->>'user',j->'manifest',j->>'sourceDigest',j->>'documentDigest');
  perform platform.log('app.draft',jsonb_build_object('app',aid,'version',vid,'digest',j->>'documentDigest'));
  return jsonb_build_object('appId',aid,'versionId',vid,'version',a.version,'draft',true);
end $$;

create or replace function platform.publish_native() returns jsonb language plpgsql as $$
declare j jsonb := platform.args(); a platform.apps; v platform.app_versions;
begin
  select * into v from platform.app_versions where workspace_id=(j->>'workspace')::uuid and app_id=(j->>'app')::uuid and id=(j->>'vid')::uuid;
  if not found then raise exception 'not_found' using errcode = 'PV015'; end if;
  if exists(select 1 from platform.native_policy where workspace_id=v.workspace_id and not enabled) then
    raise exception 'native_disabled' using errcode = 'PV015';
  end if;
  update platform.apps set current_version_id=v.id,draft_version_id=null,version=version+1,updated_at=now(),
    team_default_role=case when current_version_id is null then j->>'teamRole' else team_default_role end
    where workspace_id=v.workspace_id and id=v.app_id and draft_version_id=v.id and runtime='native' and archived_at is null and deleted_at is null
    returning * into a;
  if not found then raise exception 'stale_version' using errcode = 'PV015'; end if;
  perform platform.log('app.publish',jsonb_build_object('app',a.id,'version',v.id,'author',v.author,'digest',v.document_digest,
    'teamRole',a.team_default_role,'roles',v.manifest->'roles'),how=>j->'how');
  return jsonb_build_object('appId',a.id,'versionId',v.id,'version',a.version);
end $$;
