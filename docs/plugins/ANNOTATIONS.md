# ChatGPT tool annotations and reasons

**22 December 2026** · [Shared requirements](README.md) · [Tools](CHATGPT.md#19-model-tools)

Reasons to paste if OpenAI's form asks for them. The server states the values. `tests/platform/assistant-tools.test.ts` checks that a read-only tool changes nothing, also when it is repeated.

| Tool | Read-only | Destructive | Open world | Reason |
|---|---|---|---|---|
| `open_workspace` | true | false | false | Reads the workspaces and one screen the person may see. Creates nothing. Private account data only. |
| `open_app` | true | false | false | Reads one permitted app or draft. Private account data only. |
| `list_templates` | true | false | false | Reads the fixed catalog of templates. |
| `prepare_template_install` | false | false | false | Stores a proposal that a person must approve. Installs and overwrites nothing. |
| `read_guide` | true | false | false | Returns a fixed guide. |
| `read_app` | true | false | false | Reads the source of an app the person owns. |
| `write_app_draft` | false | false | false | Adds a private draft version and a proposal to publish it. Earlier versions stay. Publishing needs a person. |
| `describe_schema` | true | false | false | Reads the tables and fields the person may use. |
| `query_records` | true | false | false | Reads records the person may see. |
| `create_records` | false | false | false | Adds records to the workspace. Overwrites nothing. A retry with the same key adds nothing. |
| `update_records` | false | true | false | Replaces field values in existing records. Refuses when a record has changed since it was read. |
| `find_duplicates` | true | false | false | Compares records and reports groups. Never merges. |
| `plan_schema_change` | false | false | false | Stores a proposal that a person must approve. Changes no table. |
| `search_documents` | true | false | false | Searches documents that the person has opened to assistants. |
| `verify_document_quote` | true | false | false | Checks a quotation against one stored document. |
| `read_exchange_thread` | true | false | false | Reads messages the person may see. Does not mark them as read. |
| `send_email` | false | true | true | Queues an email to outside addresses. It cannot be taken back once sent. |
| `read_logs` | true | false | false | Reads the activity the person may see. |
| `list_connectors` | true | false | false | Lists permitted services. Calls none of them. |
| `platform_workspace_request` | false | true | true | Used by the panel only, never by the model. A person's press can approve a prepared change, including one that sends or reaches an outside service. |
