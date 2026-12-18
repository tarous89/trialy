// Reading records (8.1): one query, a batch of up to 12, and aggregates. Each is one
// request, one flight, under one deadline.
import type { Database } from '../db/database.js'
import { invalid } from '../db/errors.js'
import { resolveTable, type TableRef } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import { compileAggregate, type Aggregate, type Groups } from '../compiler/aggregate.js'
import { compileQuery, type Page, type Query } from '../compiler/query.js'
import { runInWorkspace } from './context.js'

export type TableQuery = Query & { table: TableRef }
export type TableAggregate = Aggregate & { table: TableRef }
type Item = { query: TableQuery } | { aggregate: TableAggregate }
type Answer = Page | Groups

const MAX_BATCH = 12

export async function queryMany(db: Database, session: Session, workspaceId: string, items: Item[]): Promise<{ results: Answer[]; dataRev: number }> {
  if (!items.length || items.length > MAX_BATCH) invalid(`A batch holds 1 to ${MAX_BATCH} queries`)
  return runInWorkspace(db, session, workspaceId, {}, ({ catalog, access }) => {
    const compiled = items.map((item, n) => 'query' in item
      ? compileQuery(catalog, resolveTable(catalog, access, item.query.table), item.query, ['q', n])
      : compileAggregate(catalog, resolveTable(catalog, access, item.aggregate.table), item.aggregate, ['q', n]))
    return {
      statements: compiled.flatMap(c => c.statements),
      args: { q: compiled.map(c => c.args) },
      read(results, rev) {
        let at = 0
        const answers = compiled.map(c => { const mine = results.slice(at, at + c.statements.length); at += c.statements.length; return c.read(mine) as Answer })
        return { results: answers, dataRev: rev }
      },
    }
  })
}

export async function queryRecords(db: Database, session: Session, workspaceId: string, query: TableQuery): Promise<Page & { dataRev: number }> {
  const { results, dataRev } = await queryMany(db, session, workspaceId, [{ query }])
  return { ...(results[0] as Page), dataRev }
}

export async function aggregateRecords(db: Database, session: Session, workspaceId: string, aggregate: TableAggregate): Promise<Groups & { dataRev: number }> {
  const { results, dataRev } = await queryMany(db, session, workspaceId, [{ aggregate }])
  return { ...(results[0] as Groups), dataRev }
}
