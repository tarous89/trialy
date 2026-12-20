-- The exchange inventory from migrations 064–068, 076, 096 and 097.
set local search_path = platform, pg_temp;
create table if not exists exchange_groups (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), owner_id text NOT NULL,
 app_id uuid, title text NOT NULL, summary text NOT NULL DEFAULT '', dates jsonb NOT NULL DEFAULT '[]',
 sender_name text NOT NULL, sender_company text NOT NULL, logo_version_id uuid REFERENCES document_versions(id), privacy_notice text NOT NULL DEFAULT '',
 gate text NOT NULL CHECK(gate IN ('none','acknowledgement','signed_document')), gate_text text NOT NULL DEFAULT '', gate_slot text,
 verify_email boolean NOT NULL DEFAULT false, messages_after_deadline boolean NOT NULL DEFAULT true,
 documents jsonb NOT NULL DEFAULT '[]', type_id uuid, type_version integer, fields jsonb NOT NULL DEFAULT '[]', questions jsonb NOT NULL DEFAULT '[]',
 max_files integer NOT NULL DEFAULT 10 CHECK(max_files BETWEEN 0 AND 10), slots jsonb NOT NULL DEFAULT '[]', email_defaults jsonb NOT NULL DEFAULT '{}',
 archived boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchanges (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid NOT NULL REFERENCES exchange_groups(id),
 record_id uuid, recipient_name text NOT NULL DEFAULT '', recipient_company text NOT NULL DEFAULT '', recipient_emails jsonb NOT NULL,
 token_hash text NOT NULL UNIQUE, link_token text NOT NULL, expires_at timestamptz, revoked_at timestamptz, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_verifications (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 email text NOT NULL, code_hash text NOT NULL, attempts integer NOT NULL DEFAULT 0, expires_at timestamptz NOT NULL,
 session_hash text UNIQUE, session_expires_at timestamptz, verified_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_drafts (
 exchange_id uuid PRIMARY KEY REFERENCES exchanges(id), workspace_id uuid NOT NULL REFERENCES workspaces(id), data jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_submissions (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 version integer NOT NULL, nonce uuid NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(exchange_id,version), UNIQUE(exchange_id,nonce)
);
create table if not exists exchange_files (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 submission_id uuid REFERENCES exchange_submissions(id), slot text, filename text NOT NULL, mime text NOT NULL, byte_size integer NOT NULL, checksum text NOT NULL, blob_id uuid references blobs(id),
 created_at timestamptz NOT NULL DEFAULT now(), removed_at timestamptz
);
create table if not exists exchange_file_acceptances (
 file_id uuid PRIMARY KEY REFERENCES exchange_files(id), workspace_id uuid NOT NULL REFERENCES workspaces(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 version_id uuid NOT NULL REFERENCES document_versions(id), actor_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_acceptances (
 submission_id uuid PRIMARY KEY REFERENCES exchange_submissions(id), workspace_id uuid NOT NULL REFERENCES workspaces(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 record_id uuid NOT NULL, actor_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_messages (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid NOT NULL REFERENCES exchange_groups(id), exchange_id uuid REFERENCES exchanges(id),
 kind text NOT NULL CHECK(kind IN ('private','clarification')), author text NOT NULL CHECK(author IN ('recipient','workspace')),
 question text, body text NOT NULL, author_id text, source_message_id uuid REFERENCES exchange_messages(id), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((kind='private' AND exchange_id IS NOT NULL) OR (kind='clarification' AND exchange_id IS NULL AND author='workspace'))
);
create table if not exists exchange_message_reads (
 message_id uuid NOT NULL REFERENCES exchange_messages(id), workspace_id uuid NOT NULL REFERENCES workspaces(id), reader text NOT NULL CHECK(reader IN ('recipient','workspace')),
 exchange_id uuid REFERENCES exchanges(id), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE NULLS NOT DISTINCT (message_id,reader,exchange_id)
);
create table if not exists exchange_events (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 kind text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_email_batches (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid NOT NULL REFERENCES exchange_groups(id),
 email_type text NOT NULL, display_name text NOT NULL, reply_to text NOT NULL, sender_user_id text NOT NULL,
 subject_template text NOT NULL, body_template text NOT NULL, overrides jsonb NOT NULL DEFAULT '{}', rendered jsonb NOT NULL,
 digest text NOT NULL, scheduled_at timestamptz, status text NOT NULL DEFAULT 'prepared' CHECK(status IN ('prepared','confirmed','sent','cancelled')),
 confirmed_at timestamptz, confirmed_by text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_emails (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid REFERENCES exchange_groups(id), exchange_id uuid REFERENCES exchanges(id),
 batch_id uuid REFERENCES exchange_email_batches(id), email_type text NOT NULL, to_email text NOT NULL, from_name text NOT NULL, reply_to text,
 subject text NOT NULL, text text NOT NULL, status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sent','delivered','bounced','complained','failed','suppressed')),
 provider_id text, attempts integer NOT NULL DEFAULT 0, diagnostic text, available_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_email_defaults (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), email_type text NOT NULL, subject text NOT NULL, body text NOT NULL,
 updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,email_type)
);
create table if not exists exchange_sender_preferences (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id text NOT NULL, name_kind text NOT NULL CHECK(name_kind IN ('organization','person','custom')),
 custom_name text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,user_id)
);
create table if not exists exchange_notifications (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), user_id text NOT NULL, exchange_id uuid NOT NULL REFERENCES exchanges(id),
 kind text NOT NULL, title text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz
);
create table if not exists exchange_visits (
 exchange_id uuid PRIMARY KEY REFERENCES exchanges(id), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 last_seen_at timestamptz NOT NULL DEFAULT now(), previous_seen_at timestamptz
);
create table if not exists exchange_views (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 document_id uuid NOT NULL, version_id uuid NOT NULL REFERENCES document_versions(id), started_at timestamptz NOT NULL DEFAULT now(),
 last_beat_at timestamptz NOT NULL DEFAULT now(), seconds integer NOT NULL DEFAULT 0 CHECK(seconds>=0)
);
create table if not exists exchange_questions (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid NOT NULL REFERENCES exchange_groups(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 body text NOT NULL, section text, document_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_answers (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid NOT NULL REFERENCES exchange_groups(id),
 question_id uuid REFERENCES exchange_questions(id), exchange_id uuid REFERENCES exchanges(id),
 visibility text NOT NULL CHECK(visibility IN ('private','room','level')), level text, question text, body text NOT NULL,
 author_id text NOT NULL, supersedes uuid REFERENCES exchange_answers(id), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((visibility='private' AND exchange_id IS NOT NULL AND level IS NULL) OR (visibility='room' AND exchange_id IS NULL AND level IS NULL) OR (visibility='level' AND exchange_id IS NULL AND level IS NOT NULL))
);
create table if not exists exchange_tracked_tables (
 group_id uuid NOT NULL REFERENCES exchange_groups(id), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 role text NOT NULL CHECK(role IN ('access','engagement','delivery','responses')), type_id uuid NOT NULL, fields jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(group_id,role)
);
create table if not exists exchange_tracked_records (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid NOT NULL REFERENCES exchange_groups(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 role text NOT NULL CHECK(role IN ('access','engagement','delivery','responses')), document_ref text NOT NULL DEFAULT '', record_id uuid NOT NULL,
 PRIMARY KEY(exchange_id,role,document_ref)
);
create table if not exists exchange_tracking_state (
 exchange_id uuid PRIMARY KEY REFERENCES exchanges(id), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 synced_until timestamptz NOT NULL, synced_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists exchange_ask_responses (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), group_id uuid NOT NULL REFERENCES exchange_groups(id), exchange_id uuid NOT NULL REFERENCES exchanges(id),
 ask_key text NOT NULL, ask_text text NOT NULL, note text NOT NULL DEFAULT '' CHECK(length(note)<=2000), nonce uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(exchange_id,nonce)
);
create table if not exists exchange_unsubscribes (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), app_id uuid, series text NOT NULL, email text NOT NULL,
 group_id uuid NOT NULL REFERENCES exchange_groups(id), exchange_id uuid REFERENCES exchanges(id), email_id uuid REFERENCES exchange_emails(id), created_at timestamptz NOT NULL DEFAULT now()
);
create table if not exists external_rejections (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id),
 object_kind text NOT NULL CHECK (object_kind IN ('form_submission','exchange_submission','exchange_file','submission_file')),
 object_id uuid NOT NULL, reason text NOT NULL, rejected_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (object_kind,object_id)
);
CREATE index if not exists exchanges_group ON exchanges(group_id);
CREATE index if not exists exchange_files_exchange ON exchange_files(exchange_id);
CREATE index if not exists exchange_messages_group ON exchange_messages(group_id);
CREATE index if not exists exchange_events_exchange ON exchange_events(exchange_id,kind);
CREATE index if not exists exchange_emails_queue ON exchange_emails(status,available_at);
CREATE index if not exists exchange_emails_provider ON exchange_emails(provider_id);
CREATE index if not exists exchange_notifications_user ON exchange_notifications(user_id,read_at);
ALTER TABLE exchange_groups add column if not exists kind text NOT NULL DEFAULT 'request' CHECK(kind IN ('request','room'));
ALTER TABLE exchange_groups add column if not exists levels jsonb NOT NULL DEFAULT '[]';
ALTER TABLE exchange_groups add column if not exists digest jsonb;
ALTER TABLE exchange_groups add column if not exists notify_engagement boolean NOT NULL DEFAULT false;
ALTER TABLE exchange_groups add column if not exists quiet_days integer NOT NULL DEFAULT 10 CHECK(quiet_days BETWEEN 1 AND 365);
ALTER TABLE exchanges add column if not exists levels jsonb NOT NULL DEFAULT '[]';
CREATE index if not exists exchange_views_exchange ON exchange_views(exchange_id,version_id,last_beat_at);
CREATE index if not exists exchange_questions_group ON exchange_questions(group_id,created_at);
CREATE index if not exists exchange_answers_group ON exchange_answers(group_id,created_at);
CREATE index if not exists exchange_tracked_tables_type ON exchange_tracked_tables(type_id);
ALTER TABLE exchange_groups add column if not exists app_ref text;
CREATE index if not exists exchange_groups_app_ref ON exchange_groups(workspace_id,app_id,app_ref) WHERE app_ref IS NOT NULL;
ALTER TABLE exchange_groups add column if not exists content jsonb;
ALTER TABLE exchange_groups add column if not exists series text CHECK(series ~ '^[A-Za-z0-9][A-Za-z0-9:._-]{0,119}$');
ALTER TABLE exchange_groups add column if not exists series_name text;
ALTER TABLE exchange_groups add column if not exists image_token text UNIQUE;
CREATE index if not exists exchange_groups_series ON exchange_groups(workspace_id,series) WHERE series IS NOT NULL;
ALTER TABLE exchange_emails add column if not exists html text;
ALTER TABLE exchange_emails add column if not exists headers jsonb NOT NULL DEFAULT '{}';
CREATE index if not exists exchange_ask_responses_group ON exchange_ask_responses(group_id,created_at);
CREATE UNIQUE index if not exists exchange_unsubscribes_key ON exchange_unsubscribes(workspace_id,coalesce(app_id,'00000000-0000-0000-0000-000000000000'::uuid),series,email);
ALTER TABLE exchange_groups add column if not exists notify_access_ending boolean NOT NULL DEFAULT true;
ALTER TABLE exchange_groups add column if not exists mode text;
ALTER TABLE exchange_files add column if not exists screening_status text NOT NULL DEFAULT 'not_screened' CHECK (screening_status IN ('not_screened','passed','failed'));
ALTER TABLE exchange_files add column if not exists screening_reason text;
create table if not exists platform.external_identities (
 user_id text not null, email text not null, verified_at timestamptz not null default now(), method text not null,
 primary key(user_id,email));
create table if not exists platform.external_links (
 id uuid primary key,workspace_id uuid not null references workspaces,owner_id text not null,
 kind text not null check(kind in ('form','view')),token_hash text unique not null,configuration jsonb not null,
 expires_at timestamptz,revoked_at timestamptz,created_at timestamptz default now());
create table if not exists platform.collection_submissions (
 id uuid primary key,workspace_id uuid not null references workspaces,link_id uuid not null references external_links,
 nonce uuid not null,data jsonb not null,files jsonb not null default '[]',record_id uuid,created_at timestamptz default now(),unique(link_id,nonce));
create table if not exists platform.exchange_abuse (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces,
 exchange_id uuid references exchanges,reason text not null,created_at timestamptz default now());
create table if not exists platform.exchange_tokens (
 token_hash text primary key, workspace_id uuid not null references workspaces, group_id uuid, exchange_id uuid, share_id uuid, link_id uuid,
 check(num_nonnulls(exchange_id,share_id,link_id)=1));
create table if not exists platform.external_rates (
 key text primary key,window_start timestamptz not null,hits integer not null);
create or replace function platform.index_external_token() returns trigger language plpgsql security definer
 set search_path=platform,pg_temp as $$
begin
 if tg_op in ('DELETE','UPDATE') then delete from exchange_tokens where token_hash=old.token_hash; end if;
 if tg_op<>'DELETE' and new.token_hash is not null then
   if tg_table_name='exchanges' then
     insert into exchange_tokens(token_hash,workspace_id,group_id,exchange_id) values(new.token_hash,new.workspace_id,new.group_id,new.id);
   elsif tg_table_name='app_shares' then
     insert into exchange_tokens(token_hash,workspace_id,share_id) values(new.token_hash,new.workspace_id,new.id);
   else
     insert into exchange_tokens(token_hash,workspace_id,link_id) values(new.token_hash,new.workspace_id,new.id);
   end if;
 end if;
 return null;
end $$;
do $$ declare t text; begin
 foreach t in array array['exchanges','app_shares','external_links'] loop
  execute format('create or replace trigger external_token after insert or update of token_hash or delete on platform.%I for each row execute function platform.index_external_token()',t);
 end loop;
 if not exists(select 1 from pg_policies where schemaname='platform' and tablename='exchange_tokens' and policyname='lookup_token') then
   create policy lookup_token on exchange_tokens for select using(token_hash=current_setting('platform.external_token',true));
 end if;
end $$;

create or replace function platform.recipient_group() returns uuid language sql stable as $$
 select nullif(current_setting('platform.group',true),'')::uuid $$;
create or replace function platform.recipient_exchange() returns uuid language sql stable as $$
 select nullif(current_setting('platform.exchange',true),'')::uuid $$;

-- The workspace policy is necessary but insufficient for a recipient. Scope
-- every exchange table to the current invitation or its shared group content.
do $$ declare t record; predicate text; begin
 for t in select table_name as rel,array_agg(column_name::text) as cols from information_schema.columns
   where table_schema='platform' and (table_name like 'exchange_%' or table_name in ('exchanges','external_rejections','external_links','collection_submissions'))
   group by table_name loop
  if exists(select 1 from pg_policies where schemaname='platform' and tablename=t.rel and policyname='recipient_scope') then continue; end if;
  predicate:=case
   when t.rel='exchange_groups' then 'id=platform.recipient_group()'
   when t.rel='exchanges' then 'id=platform.recipient_exchange()'
   when t.rel in ('exchange_messages','exchange_answers') then 'group_id=platform.recipient_group() and (exchange_id is null or exchange_id=platform.recipient_exchange())'
   when t.rel='external_rejections' then 'object_id in (select id from platform.exchange_files union all select id from platform.exchange_submissions)'
   when t.rel='external_links' then 'id=nullif(current_setting(''platform.link'',true),'''')::uuid'
   when t.rel='collection_submissions' then 'link_id=nullif(current_setting(''platform.link'',true),'''')::uuid'
   when 'exchange_id'=any(t.cols) then 'exchange_id=platform.recipient_exchange()'
   when 'group_id'=any(t.cols) then 'group_id=platform.recipient_group()'
   else 'false' end;
  execute format('create policy recipient_scope on platform.%I as restrictive using (current_setting(''platform.principal'',true) is distinct from ''recipient'' or (%s))',t.rel,predicate);
 end loop;
end $$;
set local search_path = public, pg_temp;

alter table platform.exchange_groups add column if not exists form_snapshot jsonb;
create or replace function platform.exchange_workspace(w uuid) returns table(id uuid,name text,tenant_id uuid,organization text)
 language sql stable security definer set search_path=platform,pg_temp as $$
 select x.id,x.name,o.id,o.name from workspaces x join organizations o on o.id=x.org_id
 where x.id=w and w=current_setting('platform.workspace')::uuid and x.archived_at is null $$;
create or replace function platform.exchange_sender(uid text) returns table(email text,name text)
 language sql stable security definer set search_path=platform,pg_temp as $$
 select u.email,trim(concat_ws(' ',u.first_name,u.last_name)) from public.users u where u.id=uid
 and (uid=current_setting('platform.user') or exists(select 1 from exchange_groups g where g.owner_id=uid and g.workspace_id=current_setting('platform.workspace')::uuid)) $$;
create or replace function platform.exchange_members(sender text,app uuid) returns table(id text,email text)
 language sql stable security definer set search_path=platform,pg_temp as $$
 select u.id,u.email from org_members m join public.users u on u.id=m.user_id where m.org_id=platform.request_org()
 and (m.role='owner' or u.id=sender or exists(select 1 from app_members a where a.user_id=u.id and a.app_id=app and a.role in ('owner','editor'))) $$;

create table if not exists platform.external_reports(id uuid primary key default gen_random_uuid(),reason text not null,created_at timestamptz not null default now());

create or replace function platform.exchange_budget_blocked() returns boolean language sql stable security definer
 set search_path=platform,pg_temp as $$
 select exists(select 1 from org_audit where org_id=platform.request_org() and action='exchange.email_limit'
 and at>=date_trunc('day',now(),'UTC')) $$;
