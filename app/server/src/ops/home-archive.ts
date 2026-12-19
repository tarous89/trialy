// The archive of a workspace, and the two reviewed changes to where an app is: archiving
// or restoring it, and moving it to another project (Appendix A §2b: archive_component,
// move_component). An app's owners make both; nothing of its data changes.
import { invalid } from '../db/errors.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { definePreviews } from '../previews/core.js'
import { changeApp, currentApp } from '../home/apps.js'
import { deleteArchived, listArchived } from '../home/archive.js'
import { confirmed, flag, known, oneOf, text, uuid } from '../home/input.js'

type Json = Record<string, unknown>
const version = (value: unknown): number => (Number.isInteger(value) ? Number(value) : invalid('expectedVersion: Invalid input: expected number'))
const approvedBy = (context: Context, previewId: string): Json => ({ kind: 'approval', preview: previewId, channel: context.caller.channel, ...(context.approval ? { token: context.approval.tokenId } : {}) })

define({
  // GET W/organization/archived?kind[&typeId&templateId&summaryOnly&brief]
  list_archived_items: {
    scope: 'workspace',
    run: (context, input) => {
      known(input, ['kind', 'typeId', 'templateId', 'summaryOnly', 'brief'])
      return listArchived(context, {
        kind: oneOf(input.kind, 'kind', ['apps', 'automations', 'tables', 'fields'] as const),
        typeId: input.typeId === undefined ? undefined : uuid(input.typeId, 'typeId'),
        templateId: input.templateId === undefined ? undefined : text(input.templateId, 'templateId', 80),
        summaryOnly: flag(input.summaryOnly, 'summaryOnly'), brief: flag(input.brief, 'brief'),
      })
    },
  },

  // POST W/organization/archived/delete {kind, id, key?, confirmed}. Website only.
  delete_archived_item: {
    scope: 'workspace', write: true, website: true,
    run: (context, input) => {
      known(input, ['kind', 'id', 'key', 'confirmed'])
      const kind = oneOf(input.kind, 'kind', ['app', 'automation', 'table', 'field'] as const)
      const id = uuid(input.id, 'id')
      if (input.key !== undefined && (typeof input.key !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(input.key))) invalid('key: Invalid string: must match pattern /^[a-z][a-z0-9_]{0,63}$/')
      confirmed(input.confirmed)
      return deleteArchived(context, { kind, id, key: input.key })
    },
  },
})

definePreviews('workspace', {
  // Archiving an app takes it off Home and out of every list; its tables, records, fields
  // and history stay. Restoring counts against the plan's number of apps again (5.4).
  archive_component: {
    prepare: async (context, operation) => {
      if (typeof operation.archived !== 'boolean') invalid('archived: Invalid input: expected boolean')
      const prepared = { kind: 'archive_component', componentId: uuid(operation.componentId, 'componentId'), expectedVersion: version(operation.expectedVersion), archived: operation.archived as boolean }
      const app = await currentApp(context, prepared.componentId, prepared.expectedVersion)
      const archiveReview = prepared.archived
        ? { archive: true, keeps: { tables: app.tables, automations: 0 }, automationsPaused: 0, retains: 'Tables, records, fields and history stay.' }
        : { archive: false, name: app.name, restores: [], unavailable: [], automationsRestoredDisabled: 0 }
      return { operation: prepared, shown: { archiveReview }, appId: prepared.componentId }
    },
    apply: (context, operation, preview) => changeApp(context,
      { app: operation.componentId, expected: operation.expectedVersion, archived: operation.archived, how: approvedBy(context, preview.id) },
      `archived_at = case when (platform.args()->>'archived')::boolean then coalesce(a.archived_at, now()) else null end,
       archived_by = case when (platform.args()->>'archived')::boolean then coalesce(a.archived_by, platform.args()->>'user') else null end`,
      operation.archived ? 'app.archive' : 'app.restore',
      // a restored app takes a place in the plan again; one that is not archived takes none twice
      operation.archived ? 'true' : `(exists (select 1 from platform.apps x where x.id = (platform.args()->>'app')::uuid and x.archived_at is null) or platform.claim_app_slot() > 0)`),
  },

  // Moving an app to another project. Without a project the app stays where it is: an
  // app always belongs to a project.
  move_component: {
    prepare: async (context, operation) => {
      const componentId = uuid(operation.componentId, 'componentId'), expectedVersion = version(operation.expectedVersion)
      const asked = operation.projectId === null || operation.projectId === undefined ? null : uuid(operation.projectId, 'projectId')
      const app = await currentApp(context, componentId, expectedVersion, asked)
      return { operation: { kind: 'move_component', componentId, expectedVersion, projectId: asked ?? app.projectId }, appId: componentId }
    },
    apply: (context, operation, preview) => changeApp(context,
      { app: operation.componentId, expected: operation.expectedVersion, project: operation.projectId ?? null, detail: { to: operation.projectId ?? null }, how: approvedBy(context, preview.id) },
      "project_id = coalesce((platform.args()->>'project')::uuid, a.project_id), placement_version = a.placement_version + 1", 'app.move'),
  },
})
