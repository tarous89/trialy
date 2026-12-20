-- Control plane, part 2: plans and limits (5.4), invitations (5.3), previews and approval
-- tokens (13), people (5.2).

-- ---------------------------------------------------------------------------------------
-- Plans (owner decisions D27 to D30). The four numbers are the only differences between
-- plans. This file is the source of the numbers: applying it again restores them.
-- ---------------------------------------------------------------------------------------

create table if not exists platform.plans(
  id text primary key,
  name text not null,
  position integer not null,
  price_cents integer,                 -- per month; null: agreed with each customer
  currency text,
  external_emails_per_day integer,     -- null: set per organization (plan_limits)
  max_apps integer,
  max_members integer,
  storage_bytes bigint);

insert into platform.plans(id, name, position, price_cents, currency, external_emails_per_day, max_apps, max_members, storage_bytes) values
  ('free', 'Free', 0, 0, 'usd', 10, 5, 3, 1073741824),
  ('startup', 'Startup', 1, 19500, 'usd', 50, 20, 10, 10737418240),
  ('business', 'Business', 2, 49500, 'usd', 200, 100, 99, 107374182400),
  ('enterprise', 'Enterprise', 3, null, 'usd', null, null, null, null)
on conflict (id) do update set name = excluded.name, position = excluded.position, price_cents = excluded.price_cents, currency = excluded.currency,
  external_emails_per_day = excluded.external_emails_per_day, max_apps = excluded.max_apps, max_members = excluded.max_members, storage_bytes = excluded.storage_bytes
where (platform.plans.name, platform.plans.position, platform.plans.price_cents, platform.plans.currency, platform.plans.external_emails_per_day,
       platform.plans.max_apps, platform.plans.max_members, platform.plans.storage_bytes)
  is distinct from (excluded.name, excluded.position, excluded.price_cents, excluded.currency, excluded.external_emails_per_day,
       excluded.max_apps, excluded.max_members, excluded.storage_bytes);

alter table platform.organizations add column if not exists storage_used bigint not null default 0;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'organizations_plan_fkey') then
    alter table platform.organizations add constraint organizations_plan_fkey foreign key (plan) references platform.plans(id);
  end if;
end $$;

create table if not exists platform.org_usage(
  org_id uuid not null references platform.organizations on delete cascade,
  day date not null,                   -- a calendar day in UTC
  external_emails integer not null default 0,
  primary key (org_id, day));

-- Stripe events already applied (5.4): each id is recorded once.
create table if not exists platform.stripe_events(
  id text primary key,
  received_at timestamptz not null default now());

-- The limits of an organization: plan_limits where set (Enterprise), else its plan's row.
-- A null limit is not enforced.
create or replace function platform.org_limits(org uuid)
returns table(plan text, external_emails integer, apps integer, members integer, storage bigint)
language sql stable security definer set search_path = platform, pg_temp as $$
  select o.plan,
    coalesce((o.plan_limits->>'externalEmailsPerDay')::integer, p.external_emails_per_day),
    coalesce((o.plan_limits->>'maxApps')::integer, p.max_apps),
    coalesce((o.plan_limits->>'maxMembers')::integer, p.max_members),
    coalesce((o.plan_limits->>'storageBytes')::bigint, p.storage_bytes)
  from organizations o join plans p on p.id = o.plan where o.id = org
$$;

-- PV007 carries what the router turns into the error `plan_limit` (5.4 item 6).
create or replace function platform.refuse_plan(plan text, which text, max bigint, used bigint) returns void language plpgsql as $$
begin
  raise exception '%', json_build_object('limit', which, 'max', max, 'used', used, 'plan', plan)::text using errcode = 'PV007';
end $$;

-- The organization of the workspace the request runs in.
create or replace function platform.request_org() returns uuid
language sql stable security definer set search_path = platform, pg_temp as $$
  select org_id from workspaces where id = nullif(current_setting('platform.workspace', true), '')::uuid
$$;

-- Emails to people outside through the TrialAgents sender: adds n to today's count and
-- refuses the whole send when the sum passes the limit. Runs in the statement that writes
-- the outbox rows, so a refusal queues nothing and leaves the counter as it was.
create or replace function platform.claim_external_emails(n integer, org uuid default platform.request_org()) returns integer
language plpgsql security definer set search_path = platform, pg_temp as $$
declare l record; total integer;
begin
  if n <= 0 then return 0; end if;
  select * into l from platform.org_limits(org);
  insert into org_usage(org_id, day, external_emails) values (org, (now() at time zone 'utc')::date, n)
    on conflict (org_id, day) do update set external_emails = org_usage.external_emails + excluded.external_emails
    returning external_emails into total;
  if l.external_emails is not null and total > l.external_emails then
    perform platform.refuse_plan(l.plan, 'external_emails', l.external_emails, total - n);
  end if;
  return total;
end $$;

-- An app row is about to be created or restored. Locks the organization row, counts the
-- apps that are not archived over all its workspaces, and refuses at the limit.
create or replace function platform.claim_app_slot(org uuid default platform.request_org()) returns integer
language plpgsql security definer set search_path = platform, pg_temp as $$
declare l record; used integer; seen text := current_setting('platform.workspaces', true);
begin
  perform 1 from organizations where id = org for update;
  select * into l from platform.org_limits(org);
  perform set_config('platform.workspaces', (select coalesce(array_agg(id), '{}')::text from workspaces where org_id = org), true);
  select count(*) into used from apps a join workspaces w on w.id = a.workspace_id where w.org_id = org and a.archived_at is null;
  perform set_config('platform.workspaces', coalesce(seen, ''), true);
  if l.apps is not null and used >= l.apps then perform platform.refuse_plan(l.plan, 'apps', l.apps, used); end if;
  return used + 1;
end $$;

-- A member is about to be invited (check only) or added (the caller inserts the row in
-- the same transaction; the lock on the organization row keeps two acceptances apart).
create or replace function platform.claim_member_slot(org uuid, adding integer default 1) returns integer
language plpgsql security definer set search_path = platform, pg_temp as $$
declare l record; used integer;
begin
  perform 1 from organizations where id = org for update;
  select * into l from platform.org_limits(org);
  select count(*) into used from org_members where org_id = org;
  if l.members is not null and used + adding > l.members then perform platform.refuse_plan(l.plan, 'members', l.members, used); end if;
  return used + adding;
end $$;

-- A new stored file of `bytes` bytes (6.6). With check_only the counter is left alone:
-- the first request of an upload asks before any byte is sent.
create or replace function platform.claim_storage(bytes bigint, check_only boolean default false, org uuid default platform.request_org()) returns bigint
language plpgsql security definer set search_path = platform, pg_temp as $$
declare l record; used bigint;
begin
  select * into l from platform.org_limits(org);
  if check_only then
    select storage_used into used from organizations where id = org;
  else
    update organizations set storage_used = storage_used + bytes where id = org returning storage_used - bytes into used;
  end if;
  if l.storage is not null and used + bytes > l.storage then perform platform.refuse_plan(l.plan, 'storage', l.storage, used); end if;
  return used + bytes;
end $$;

-- At least one owner, always (5.3).
create or replace function platform.keep_an_owner() returns trigger language plpgsql as $$
begin
  if exists (
    select 1 from (select distinct org_id from old_rows) o
    where exists (select 1 from platform.organizations g where g.id = o.org_id)
      and not exists (select 1 from platform.org_members m where m.org_id = o.org_id and m.role = 'owner')) then
    raise exception 'an organization needs an owner' using errcode = 'PV014';
  end if;
  return null;
end $$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgrelid = 'platform.org_members'::regclass and tgname = 'keep_an_owner_update') then
    create trigger keep_an_owner_update after update on platform.org_members referencing old table as old_rows for each statement execute function platform.keep_an_owner();
    create trigger keep_an_owner_delete after delete on platform.org_members referencing old table as old_rows for each statement execute function platform.keep_an_owner();
  end if;
end $$;

-- ---------------------------------------------------------------------------------------
-- Invitations to an organization (5.3). The link is the credential; only its hash is
-- stored. An invitation belongs to an organization, so the table is global: it has no
-- row policy and no grant to workspace roles, and only control-plane code reads it.
-- ---------------------------------------------------------------------------------------

create table if not exists platform.invitations(
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references platform.organizations on delete cascade,
  home_workspace_id uuid not null references platform.workspaces on delete cascade,   -- where it was created and what it opens
  label text not null,
  role text not null check (role in ('owner', 'member')),
  grants jsonb not null default '{}',
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz, accepted_by text,
  revoked_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now());
create index if not exists invitations_org on platform.invitations(org_id, created_at desc);

-- ---------------------------------------------------------------------------------------
-- Previews and approval tokens (13). A preview is a prepared change waiting for a
-- person's confirmation; the digest binds it to the versions it was prepared against.
-- ---------------------------------------------------------------------------------------

create table if not exists platform.previews(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references platform.workspaces on delete cascade,
  user_id text not null,
  principal text not null,
  app_id uuid,
  kind text not null,
  operation jsonb not null,
  digest text not null,
  access_version bigint not null,
  schema_version bigint not null,
  impact jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  discarded_at timestamptz,
  result jsonb);
create index if not exists previews_waiting on platform.previews(workspace_id, user_id, created_at desc) where consumed_at is null and discarded_at is null;

create table if not exists platform.approval_tokens(
  token_hash text primary key,
  workspace_id uuid not null references platform.workspaces on delete cascade,
  user_id text not null,
  digest text not null,
  channel text not null check (channel in ('panel-chatgpt', 'panel-claude')),
  expires_at timestamptz not null,
  used_at timestamptz);

-- ---------------------------------------------------------------------------------------
-- People (5.2): the shared accounts of the Intel service, public.users. Workspace roles
-- have no privilege there; this is their one view of it, limited to the organization of
-- the request's workspace.
-- ---------------------------------------------------------------------------------------

create or replace function platform.org_people(org uuid default platform.request_org())
returns table(user_id text, role text, email text, first_name text, last_name text, joined_at timestamptz)
language plpgsql stable security definer set search_path = platform, public, pg_temp as $$
begin
  return query
    select m.user_id, m.role, u.email::text, u.first_name::text, u.last_name::text, m.created_at
    from org_members m left join public.users u on u.id = m.user_id
    where m.org_id = org;
end $$;

-- A guard inside a one-flight control request: PV015 with the error code as its message.
create or replace function platform.require(ok boolean, code text default 'forbidden') returns boolean language plpgsql as $$
begin
  if ok is not true then raise exception '%', code using errcode = 'PV015'; end if;
  return true;
end $$;

-- The plan of an organization with its limits and its current use (5.4; the Subscription
-- page and the `plan_limit` notice read it). Counts every workspace of the organization,
-- whatever the caller may see of them.
create or replace function platform.org_plan(org uuid default platform.request_org()) returns jsonb
language plpgsql stable security definer set search_path = platform, pg_temp as $$
declare l record; seen text := current_setting('platform.workspaces', true); apps_used integer; result jsonb;
begin
  select * into l from platform.org_limits(org);
  if not found then return null; end if;
  perform set_config('platform.workspaces', (select coalesce(array_agg(id), '{}')::text from workspaces where org_id = org), true);
  select count(*) into apps_used from apps a join workspaces w on w.id = a.workspace_id where w.org_id = org and a.archived_at is null;
  perform set_config('platform.workspaces', coalesce(seen, ''), true);
  select jsonb_build_object(
    'plan', l.plan,
    'limits', jsonb_build_object('externalEmails', l.external_emails, 'apps', l.apps, 'members', l.members, 'storage', l.storage),
    'usage', jsonb_build_object(
      'externalEmails', coalesce((select external_emails from org_usage where org_id = org and day = (now() at time zone 'utc')::date), 0),
      'apps', apps_used,
      'members', (select count(*) from org_members where org_id = org),
      'storage', (select storage_used from organizations where id = org)),
    'billing', (select jsonb_build_object('subscribed', billing ? 'subscription', 'status', billing->>'status', 'renewsAt', billing->>'currentPeriodEnd', 'endsAtPeriodEnd', coalesce((billing->>'cancelAtPeriodEnd')::boolean, false))
                from organizations where id = org))
  into result;
  return result;
end $$;

-- A person's own role on an app may be "No access" (Appendix C §D.3, "People and roles"):
-- it overrides the team default for that person.
do $$ begin
  if exists (select 1 from pg_constraint where conrelid = 'platform.app_members'::regclass and conname = 'app_members_role_check'
             and pg_get_constraintdef(oid) not like '%none%') then
    alter table platform.app_members drop constraint app_members_role_check;
    alter table platform.app_members add constraint app_members_role_check check (role in ('owner', 'editor', 'viewer', 'none'));
  end if;
end $$;
