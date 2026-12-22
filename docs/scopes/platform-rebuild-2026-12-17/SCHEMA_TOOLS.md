# Schema tools

Ask ChatGPT or Claude to check a table's connections, find duplicates or plan a change. Duplicate checks use declared unique fields or the first text field by default. Every change needs a separate human approval. A merge, archive or unlink must be approved on the website. Database no longer has its own Schema tools panel (22 December 2026). It lists merges that can still be undone.

## Planning through the router or an assistant

Read `describe_schema` first. Use `exact: true` for current row and populated-field counts. Pass the returned schema version and a list of steps in the operation supplied to `plan_schema_change`. The website also accepts the steps and version directly. Use table IDs or keys. Column references use keys or IDs. For example, to combine company directories by email, use the following operation.

```json
{
  "kind": "schema_change",
  "schemaVersion": 12,
  "steps": [{
    "kind": "merge_tables",
    "from": "leads",
    "into": "contacts",
    "column_map": {"company": "organization"},
    "match": ["email"],
    "field_rule": {"phone": "prefer_non_empty"}
  }]
}
```

Fields with the same keys map automatically. Unmapped fields remain in the archive for 90 days. The plan rejects ambiguous matches, incompatible types and missing app fields. With no match key, every source row gets a new ID. A match can use up to ten source fields. Blank text and null keys do not match. Text comparison trims and folds case. Matching rows use destination values unless empty by default. Rules for individual fields are keyed by source field.

| Step | Inputs |
|---|---|
| create_table | label, optional key and appId, columns with key, label and kind |
| add_column | table and column definition in the editor format |
| rename_table, rename_column | table, label and column key for a column rename |
| set_required, set_unique | table, column and boolean value |
| set_choices | table, column and choices array |
| set_derivation | table, column and derivation containing a formula, lookup or computed definition for a calculated field |
| change_kind | table, column and to. For optional fields, on_invalid can be empty to clear values that cannot convert |
| set_searchable, add_index, drop_index | table and columns array in order |
| link_tables | table, target, column definition and optional multiple flag |
| archive_table, restore_table | table. Use its ID for an archived table |
| archive_column, restore_column, unlink_tables | table and column |
| merge_tables | from, into, column_map, optional match and field_rule |
| merge_columns | table, from, into and rule |
| merge_rows | table, keep, absorb array of up to 100 row IDs and field_rule |
| restore_merge | requestId from the approved merge |

Value rules are `keep_into`, `keep_from`, `prefer_non_empty` and `concatenate` for text. Multiple links are combined as a set. Use one merge or recovery per plan. Other plans can contain up to 25 steps against the current catalog. Plan operations on new objects once the creation receipt supplies their IDs. An organization owner can approve all steps. An app owner can create a table with their appId or add a column to a table that app owns.

## Recovery

An organization owner sees recent merges at the top of Database for 90 days. Choose Review undo. The review identifies later edits that prevent a full reversal. In that case the archived source returns and the current data and app connections remain. Check this report before approving. Changes since the preview can require a new review. Ordinary archive restores only reactivate catalog entries. Use merge recovery for an inverse operation.

Large approved plans return `applying`. The website polls `schema_job` with the previewId for the final receipt. An interrupted worker can resume from the approved preview. Confirming the same preview again returns the recorded outcome.

## Calculations

A computed definition contains `fields` (input keys) and `source` (a JavaScript expression body ending in return). For example, `const cost = input.units * input.price; return cost / input.people;`. The translator accepts constants, early returns, conditionals, a limited set of numeric and string functions and ISO dates. It never evaluates JavaScript. SQL nulls represent missing or unconvertible values and division by zero. A text operand makes + concatenate. Use ?? for a fallback. Same-row inputs use a stored generated column. Lookups and calculations over other calculated fields are evaluated when queried and cannot be indexed. No calculation can depend on more than five lookups or three calculation levels.
