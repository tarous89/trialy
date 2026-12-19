// The Database screens: what they change. Every change is prepared, reviewed and
// confirmed through prepare_change and commit_change (ops/previews.ts); the kinds are
// registered here. Rows go through the record engine (records/save.ts), table edits
// through one schema change (catalog/change.ts).
import { definePreviews } from '../previews/core.js'
import { recordPreviews } from '../database/records.js'
import { viewPreviews } from '../database/views.js'
import { schemaPreviews } from '../database/schema-changes.js'

// create_record, update_record, bulk_records, database_changes
definePreviews('data', recordPreviews)
// create_view, update_view
definePreviews('data', viewPreviews)
// create_type, update_type, migrate_type, restore_archived_schema
definePreviews('data', schemaPreviews)
