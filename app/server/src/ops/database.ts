// The Database screens: what they read (Appendix A §3c and the REST addresses the
// interface used before the transport was replaced). Each operation translates the
// interface's request to the record engine (records/query.ts) and answers in the keys the
// screens read; the work is in the modules under ../database.
import { define } from '../router/route.js'
import { accountSchema, listTables, workspaceSchema } from '../database/tables.js'
import { readRecords, referenceOptions, summarizeRecords, tablePage } from '../database/reads.js'
import { recordVersions } from '../database/versions.js'
import { listViews } from '../database/views.js'
import { checkImport } from '../database/import-check.js'

define({
  // POST /api/account/schema {offset, limit}: the tables of every workspace of the person.
  read_account_schema: { scope: 'account', run: ({ db, session }, input) => accountSchema(db, session, input) },
  // POST W/organization/data {typeId, offset, limit, query, sortField, descending, projectId}
  read_database_table: { scope: 'workspace', run: ({ db, session, workspaceId }, input) => tablePage(db, session, workspaceId, input) },
  // POST W/organization/schema {offset, limit, typeId}
  read_workspace_schema: { scope: 'workspace', run: ({ db, session, workspaceId }, input) => workspaceSchema(db, session, workspaceId, input) },
  // GET W/types/:typeId/references/:field?q=&offset= (the panel sent it under this name)
  reference_options: { scope: 'workspace', run: ({ db, session, workspaceId }, input) => referenceOptions(db, session, workspaceId, input) },

  // GET W/types
  list_tables: { scope: 'workspace', run: ({ db, session, workspaceId }) => listTables(db, session, workspaceId) },
  // GET W/views
  list_views: { scope: 'workspace', run: ({ db, session, workspaceId }) => listViews(db, session, workspaceId) },
  // GET W/types/:typeId/records?state=&q=&viewId=&limit=&offset=&dateField=&dueBefore=&month=
  read_records: { scope: 'workspace', run: ({ db, session, workspaceId }, input) => readRecords(db, session, workspaceId, input) },
  // GET W/types/:typeId/aggregate?groupBy=&metric=
  summarize_records: { scope: 'workspace', run: ({ db, session, workspaceId }, input) => summarizeRecords(db, session, workspaceId, input) },
  // GET W/records/:id/versions?offset=
  record_versions: { scope: 'workspace', run: ({ db, session, workspaceId }, input) => recordVersions(db, session, workspaceId, input) },
  // POST W/import-check {typeId, headers, rows}. Saves nothing: it says what an import would do.
  check_import: { scope: 'workspace', run: ({ db, session, workspaceId }, input) => checkImport(db, session, workspaceId, input) },
})
