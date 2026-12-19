-- Owned by the login role. Apps never query the global catalog directly.
create table if not exists platform.templates (
  id text primary key, version text not null, digest text not null, definition jsonb not null
);
