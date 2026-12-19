-- TrialAgents Platform: what the Database screens need beside the data core. Applied after
-- 30-screens.sql and before 90-security.sql, which gives every table with a workspace_id
-- column its row policy and grants (see 10-core.sql for the rules of these files).

-- What a table describes (the interface's "concept": person, organization, project,
-- location). Shown beside the table; nothing is derived from it.
alter table platform.tables add column if not exists concept text;

-- Saved views (TECHNICAL_SCOPE.md 6.2): a named way of looking at one table. The
-- configuration holds field keys, which never change when a field is renamed, so a view
-- survives renames; a view that names a field its reader cannot see is not listed.
create table if not exists platform.views(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references platform.workspaces on delete cascade,
  table_id uuid not null,
  name text not null,
  kind text not null check (kind in ('table', 'list', 'form', 'comparison', 'dashboard', 'timeline', 'calendar')),
  config jsonb not null default '{}',
  version integer not null default 1,
  created_by text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, table_id) references platform.tables(workspace_id, id) on delete cascade);
create index if not exists views_workspace on platform.views(workspace_id, table_id);
