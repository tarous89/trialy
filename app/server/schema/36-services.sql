-- Phase 4. All tenant tables take the forced policy and grants in 90-security.
create table if not exists platform.connectors (
  workspace_id uuid not null references platform.workspaces, id uuid primary key,
  config jsonb not null, version int not null default 1, credential text, rotated_at timestamptz,
  sender text, removed boolean not null default false, unique(workspace_id,id)
);
create table if not exists platform.connector_reviews (
  workspace_id uuid not null references platform.workspaces, id uuid primary key,
  created_by text not null, body jsonb not null, digest text not null,
  expires_at timestamptz not null default now()+interval '30 minutes', result jsonb
);
create table if not exists platform.connector_calls (
  workspace_id uuid not null, id uuid primary key, connector_id uuid not null, connector_version int not null,
  operation text not null, user_id text not null, principal text not null, app_id uuid, version_id uuid,
  created_at timestamptz not null default now(), status text not null, request_key text not null, digest text not null,
  supplied_bytes int not null, request_bytes int, response_bytes int, duration_ms int,
  payload jsonb, result jsonb, lease_until timestamptz, lease uuid,
  foreign key(workspace_id,connector_id) references platform.connectors(workspace_id,id),
  unique(connector_id,user_id,request_key)
);
create index if not exists calls_recent on platform.connector_calls(connector_id,created_at desc);
create table if not exists platform.email_outbox (
  workspace_id uuid not null references platform.workspaces, id uuid primary key, user_id text not null,
  principal text not null, app_id uuid, version_id uuid, sender text not null, call_id uuid,
  request_key text not null, digest text not null, payload jsonb not null, external_count int not null,
  created_at timestamptz not null default now(), not_before timestamptz not null,
  status text not null default 'queued', attempts int not null default 0,
  lease_until timestamptz, lease uuid, provider_id text, event_at timestamptz,
  unique(workspace_id,user_id,request_key)
);
create index if not exists email_due on platform.email_outbox(not_before) where status in ('queued','sending');
create index if not exists email_provider on platform.email_outbox(provider_id) where provider_id is not null;

-- Signed events can arrive before a delivery receipt. Only the worker/login role
-- can inspect the global inbox and suppression table.
create table if not exists platform.mail_events (
  id text primary key, provider_id text not null, kind text not null, recipients jsonb not null,
  happened_at timestamptz not null, received_at timestamptz not null default now(), processed boolean default false
);
create table if not exists platform.mail_blocked (
  address text primary key, reason text not null, created_at timestamptz default now()
);
create or replace function platform.email_info(addresses jsonb) returns jsonb
language sql stable security definer set search_path=platform,pg_temp as $$
  select jsonb_build_object('name',o.name,'blocked',exists(
    select 1 from mail_blocked where address in (select jsonb_array_elements_text(addresses))),
    'outside',(select count(*) from jsonb_array_elements_text(addresses) a(email)
     where not exists(select 1 from org_members m join public.users u on u.id=m.user_id
       where m.org_id=o.id and lower(u.email)=a.email)))
  from organizations o where o.id=platform.request_org()
$$;
create or replace function platform.cancel_mail(mid uuid) returns boolean
language plpgsql security definer set search_path=platform,pg_temp as $$
declare m email_outbox;
begin
  update email_outbox set status='cancelled',payload='{}'
    where id=mid and workspace_id=current_setting('platform.workspace')::uuid
    and user_id=current_setting('platform.user') and status='queued' and attempts=0
    and not_before>now() returning * into m;
  if not found then return false; end if;
  if m.external_count>0 then
    update org_usage set external_emails=greatest(0,external_emails-m.external_count)
      where org_id=platform.request_org() and day=(m.created_at at time zone 'utc')::date;
  end if;
  update connector_calls set status='cancelled' where id=m.call_id;
  return true;
end $$;

create table if not exists platform.blobs (
  workspace_id uuid not null references platform.workspaces, id uuid primary key, user_id text not null,
  app_id uuid, version_id uuid, filename text not null, mime text not null, ai_readable boolean not null,
  size int not null check(size between 1 and 26214400), received int not null default 0,
  created_at timestamptz not null default now(), committed boolean not null default false,
  unique(workspace_id,id)
);
create table if not exists platform.blob_parts (
  workspace_id uuid not null, blob_id uuid not null, start_at int not null, bytes bytea not null,
  primary key(blob_id,start_at), foreign key(workspace_id,blob_id) references platform.blobs(workspace_id,id) on delete cascade,
  check(octet_length(bytes) between 1 and 1048576)
);
create table if not exists platform.documents (
  workspace_id uuid not null references platform.workspaces, id uuid primary key, app_id uuid,
  name text not null, folder text, current_version uuid, controls jsonb not null default '{}',
  archived boolean not null default false, unique(workspace_id,id)
);
create table if not exists platform.document_versions (
  workspace_id uuid not null, id uuid primary key, document_id uuid not null, blob_id uuid not null unique,
  ai_readable boolean not null, author text not null, created_at timestamptz not null default now(),
  extraction text not null default 'pending', recognized_by text, lease uuid, lease_until timestamptz, attempts int not null default 0,
  unique(workspace_id,id), foreign key(workspace_id,document_id) references platform.documents(workspace_id,id),
  foreign key(workspace_id,blob_id) references platform.blobs(workspace_id,id)
);
create table if not exists platform.document_text (
  workspace_id uuid not null, version_id uuid not null, page int not null, content text not null,
  terms tsvector generated always as (to_tsvector('simple',content)) stored,
  primary key(version_id,page), foreign key(workspace_id,version_id) references platform.document_versions(workspace_id,id)
);
create index if not exists document_terms on platform.document_text using gin(terms);
create table if not exists platform.document_places (
  workspace_id uuid not null, version_id uuid not null, table_id uuid not null, row_id uuid not null, field text not null,
  primary key(version_id,table_id,row_id,field),
  foreign key(workspace_id,version_id) references platform.document_versions(workspace_id,id)
);
create index if not exists places_row on platform.document_places(table_id,row_id);
create table if not exists platform.document_confirmations (
  workspace_id uuid not null, version_id uuid not null, user_id text not null, at timestamptz default now(),
  primary key(version_id,user_id), foreign key(workspace_id,version_id) references platform.document_versions(workspace_id,id)
);

-- The same predicate is used before opening a file, searching its pages and
-- attaching its version to another record. An app has an additional ceiling.
create or replace function platform.document_visible(vid uuid, allowed uuid[], editing boolean)
returns boolean language plpgsql stable as $$
begin
  return exists(
    select 1 from platform.document_versions v join platform.documents d on d.id=v.document_id
    left join platform.apps a on a.id=nullif(current_setting('platform.app',true),'')::uuid
    left join platform.app_versions av on av.id=(platform.args()->>'nativeVersion')::uuid and av.app_id=a.id
    where v.id=vid and not d.archived
      and (current_setting('platform.principal')='person' or v.ai_readable)
      and (nullif(current_setting('platform.app',true),'') is null or (
        av.manifest->>'documents' in ('read','write') and (not editing or av.manifest->>'documents'='write')
        and (d.app_id=a.id or exists(
          select 1 from platform.document_places p join platform.app_bindings b on b.table_id=p.table_id and b.app_id=a.id
          where p.version_id in (select dv.id from platform.document_versions dv where dv.document_id=d.id) and p.table_id=any(allowed) and (a.scope='workspace' or exists(
            select 1 from _project_rows pr where pr.project_id=a.project_id and pr.table_id=p.table_id and pr.row_id=p.row_id))))))
      and (current_setting('platform.org_role')='owner' or
        not exists(select 1 from platform.document_places p where p.version_id in (select dv.id from platform.document_versions dv where dv.document_id=d.id)) or
        exists(select 1 from platform.document_places p where p.version_id in (select dv.id from platform.document_versions dv where dv.document_id=d.id) and p.table_id=any(allowed))));
end $$;

create or replace function platform.attach_documents() returns boolean language plpgsql as $$
declare j jsonb:=platform.args(); item jsonb; vid uuid; allowed uuid[];
begin
  allowed:=array(select jsonb_array_elements_text(j->'documentTables')::uuid);
  for item in select jsonb_array_elements(j->'places') loop
    for vid in select jsonb_array_elements_text(item->'versions')::uuid loop
      if not platform.document_visible(vid,allowed,false) then
        raise exception 'not_found' using errcode='PV015';
      end if;
    end loop;
    delete from platform.document_places where table_id=(item->>'table')::uuid
      and row_id=(item->>'row')::uuid and field=item->>'field';
    insert into platform.document_places(workspace_id,version_id,table_id,row_id,field)
      select (j->>'workspace')::uuid,x::uuid,(item->>'table')::uuid,(item->>'row')::uuid,item->>'field'
        from jsonb_array_elements_text(item->'versions') x on conflict do nothing;
  end loop;
  return true;
end $$;

create or replace function platform.connector_people() returns table(id text,name text,owner boolean)
language sql stable security definer set search_path=platform,pg_temp as $$
  select m.user_id,trim(concat_ws(' ',u.first_name,u.last_name)),m.role='owner'
    from org_members m join public.users u on u.id=m.user_id
    where m.org_id=platform.request_org() and (m.role='owner' or exists(
      select 1 from workspace_members wm where wm.user_id=m.user_id and wm.workspace_id=current_setting('platform.workspace')::uuid))
$$;

create table if not exists platform.service_metrics (
  workspace_id uuid not null references platform.workspaces, day date not null, audit_rows bigint not null,
  audit_bytes bigint not null, file_bytes bigint not null, primary key(workspace_id,day)
);
