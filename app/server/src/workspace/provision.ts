// Creating the control plane, an organization and a workspace (6.1, 9.5). All of it runs
// as the login role in conventional transactions: none of it is on the hot path.
import { templatesFor } from '../catalog/templates.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Database, Transaction } from '../db/database.js'

export type Actor = { userId: string; principal: string; requestId?: string }

// Applies the files of schema/ in name order as one unit: idempotent and additive,
// serialised by an advisory lock. A version that is already applied costs one small read,
// so the first request of a process may call this (house convention) without touching
// anything.
let appliedDigest: string | undefined
// Worked out with path functions, not `new URL(literal, import.meta.url)`: a bundler reads
// that form as an asset to resolve at build time, and the adapter passes its own directory.
function defaultSchemaDirectory(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'schema') + '/'
}

export async function applySchema(db: Database, schemaDirectory?: string): Promise<void> {
  // A bundler moves this module; the host then says where the staged files are.
  const directory = schemaDirectory ? schemaDirectory.replace(/\/?$/, '/') : defaultSchemaDirectory()
  const text = fs.readdirSync(directory).filter(name => name.endsWith('.sql')).sort().map(name => fs.readFileSync(directory + name, 'utf8')).join('\n')
  const catalog = templatesFor(directory)
  const digest = crypto.createHash('sha256').update(text).update(JSON.stringify(catalog.map(t=>t.digest))).digest('hex')
  if (appliedDigest === digest) return
  const current = async (run: (text: string) => Promise<Record<string, unknown>[]>) =>
    (await run("select to_regclass('platform.schema_applied') is not null as known"))[0].known
      ? (await run('select digest from platform.schema_applied'))[0]?.digest : undefined
  if (await current(t => db.run(t)) !== digest) {
    await db.transaction(async tx => {
      await tx.unsafe("select pg_advisory_xact_lock(hashtext('platform.schema.v1'))")
      if (await current(t => tx.unsafe(t)) === digest) return
      // The files are idempotent, so a re-apply raises a notice per existing object; the host
      // application prints notices, and these say nothing.
      await tx.unsafe('set local client_min_messages = warning')
      await tx.unsafe(text)
      await tx.unsafe('delete from platform.templates')
      await tx.unsafe(`insert into platform.templates(id,version,digest,definition)
        select t->>'id',t->>'version',t->>'digest',t from jsonb_array_elements($1::jsonb) t`, [JSON.stringify(catalog)])
      await tx.unsafe('insert into platform.schema_applied(digest) values ($1) on conflict (one) do update set digest = excluded.digest, at = now()', [digest])
    })
  }
  appliedDigest = digest
}

export const createOrganization = (db: Database, input: { name: string; ownerUserId: string }): Promise<string> =>
  db.transaction(tx => createOrganizationIn(tx, input))

export async function createOrganizationIn(tx: Transaction, input: { name: string; ownerUserId: string }): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe('insert into platform.organizations(id, name) values ($1, $2)', [id, input.name])
  await tx.unsafe("insert into platform.org_members(org_id, user_id, role) values ($1, $2, 'owner')", [id, input.ownerUserId])
  await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'organization.create', $3)",
    [id, input.ownerUserId, JSON.stringify({ name: input.name })])
  return id
}

// A workspace is a schema, a database role without login, the log, the table revisions
// and project membership. The role gets rights on this schema only.
export const createWorkspace = (db: Database, input: { orgId: string; name: string }, actor: Actor): Promise<string> =>
  db.transaction(tx => createWorkspaceIn(tx, input, actor))

export async function createWorkspaceIn(tx: Transaction, input: { orgId: string; name: string }, actor: Actor): Promise<string> {
  const id = crypto.randomUUID()
  const hex = id.replaceAll('-', '')
  const schema = `ws_${hex}`
  const role = `wsr_${hex}`
  // Two workspaces created at once both change grants on the login role and fail with
  // "tuple concurrently updated" (measured in phase 0): creation is serialised.
  await tx.unsafe("select pg_advisory_xact_lock(hashtext('platform.create_workspace'))")
  await tx.unsafe(`
      create role ${role} nologin;
      grant ${role} to current_user with inherit false, set true;
      grant platform_workspace to ${role};
      create schema ${schema};
      grant usage on schema ${schema} to ${role};
      alter default privileges in schema ${schema} grant select, insert, update on tables to ${role};
      create table ${schema}._audit(
        seq bigint generated always as identity primary key,
        at timestamptz not null default now(),
        request_id uuid, user_id text, principal text, app_id uuid, action text not null,
        table_id uuid, row_id uuid, changes jsonb, detail jsonb, "authorization" jsonb);
      create index on ${schema}._audit(table_id, row_id, seq desc);
      create index on ${schema}._audit(at desc);
      create index on ${schema}._audit(app_id, at desc);
      create index on ${schema}._audit(user_id, at desc);
      create index on ${schema}._audit(request_id);
      revoke update on ${schema}._audit from ${role};
      create trigger frozen before update or delete on ${schema}._audit for each statement execute function platform.audit_frozen();
      create table ${schema}._rev(table_id uuid primary key, rev bigint not null default 0);
      create table ${schema}._project_rows(project_id uuid not null, table_id uuid not null, row_id uuid not null, primary key(project_id, table_id, row_id));
      create index on ${schema}._project_rows(table_id, row_id);
      grant delete on ${schema}._project_rows to ${role};
      create trigger audit_insert after insert on ${schema}._project_rows referencing new table as new_rows for each statement execute function platform.audit_project_rows();
      create trigger audit_delete after delete on ${schema}._project_rows referencing old table as old_rows for each statement execute function platform.audit_project_rows();`)
  await tx.unsafe('insert into platform.workspaces(id, org_id, name, schema_name, db_role) values ($1, $2, $3, $4, $5)', [id, input.orgId, input.name, schema, role])
  await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, request_id, action, detail) values ($1, $2, $3, $4, 'workspace.create', $5)",
      [input.orgId, actor.userId, actor.principal, actor.requestId ?? null, JSON.stringify({ workspaceId: id, name: input.name })])
  return id
}
