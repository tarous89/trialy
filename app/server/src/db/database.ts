// The database adapter (7.1 rule 1). A request is one transaction sent in one flight on a
// reserved connection: begin | values message | work message | commit. No statement has
// bind parameters, and no value is in any text but the values message.
//
// `sql` is the host's postgres.js client (Intel's shared client in production).
import { AsyncLocalStorage } from 'node:async_hooks'
import { valuesJson, valuesMessage } from './values.js'
import { Governor } from './governor.js'

type Rows = Record<string, unknown>[]
type Pending = Promise<Rows | Rows[]> & { cancel?: () => void }
export type Connection = { unsafe: (text: string, values?: unknown[]) => Pending; release: () => void }
export type Transaction = { unsafe: (text: string, values?: unknown[]) => Promise<Rows> }
export type Sql = {
  reserve: () => Promise<Connection>
  begin: <T>(run: (transaction: Transaction) => Promise<T>) => Promise<T>
  unsafe: (text: string, values?: unknown[]) => Promise<Rows>
}

export type RequestArgs = Record<string, unknown> & { budgetMs?: number }
export type RequestResult = { rev: number; results: unknown[] }

// Flights are counted per operation: a test wraps an operation in countFlights and
// asserts the number (section 20).
const counter = new AsyncLocalStorage<{ flights: number }>()
export async function countFlights<T>(run: () => Promise<T>): Promise<{ value: T; flights: number }> {
  const store = { flights: 0 }
  const value = await counter.run(store, run)
  return { value, flights: store.flights }
}
const flight = (n = 1) => { const store = counter.getStore(); if (store) store.flights += n }

const DEFAULT_BUDGET_MS = 15_000

export class Database {
  constructor(private sql: Sql, readonly governor = new Governor()) {}

  private scope?: { connection: Connection; started: boolean; committed: boolean; workspace: string }
  get inApproval(): boolean { return !!this.scope }

  // Hold a single governor slot and connection from the lock to the receipt. The
  // first request starts the transaction and the receipt commits it, without
  // separate round trips. No external I/O inside this callback.
  async approval<T>(workspace: string, run: (db: Database) => Promise<T>): Promise<T> {
    if (this.scope) throw new Error('Nested approval')
    return this.governor.run(workspace, async () => {
      const connection = await this.sql.reserve()
      const db = new Database(this.sql, this.governor)
      const scope = { connection, started: false, committed: false, workspace }
      db.scope = scope
      try {
        return await run(db)
      } finally {
        try {
          // Failed approval, or a duplicate click reading an existing receipt.
          if (scope.started && !scope.committed) { flight(); await connection.unsafe('rollback') }
        } finally { connection.release() }
      }
    })
  }

  // A receipt must update exactly one locked preview. The check is in SQL so an
  // absent row aborts the transaction before the pipelined commit.
  async finishApproval(args: RequestArgs, statement: string): Promise<void> {
    if (!this.scope?.started || this.scope.committed || this.scope.workspace !== args.workspace) throw new Error('No active approval')
    await this.send(args, 'select platform.begin_request(); select platform.tick(); ' + statement, 'savepoint receipt', true)
    this.scope.committed = true
  }

  // A workspace request. Every statement returns one row with one json column named r.
  async request(args: RequestArgs, statements: string[]): Promise<RequestResult> {
    const work = ['select platform.begin_request() as rev', ...statements.flatMap(s => ['select platform.tick()', s])].join(';\n')
    const sets = await this.flight(args, work, 'begin')
    return { rev: Number(sets[0][0].rev), results: sets.filter((_, i) => i > 0 && i % 2 === 0).map(rows => rows[0]?.r) }
  }

  // A control-plane request: platform tables only, no workspace schema, no role switch (9.5).
  async control(args: RequestArgs, statements: string[]): Promise<unknown[]> {
    const work = ['select platform.begin_control_request() as n', ...statements.flatMap(s => ['select platform.tick()', s])].join(';\n')
    const sets = await this.flight(args, work, 'begin')
    return sets.filter((_, i) => i > 0 && i % 2 === 0).map(rows => rows[0]?.r)
  }

  private flight(args: RequestArgs, work: string, begin: string): Promise<Rows[]> {
    if (this.scope) {
      if (this.scope.committed || args.workspace !== this.scope.workspace) throw new Error('Invalid approval scope')
      const start = this.scope.started ? '' : 'begin; '
      this.scope.started = true
      return this.send(args, work, start + 'savepoint operation')
    }
    return this.governor.run(typeof args.workspace === 'string' ? args.workspace : null, () => this.send(args, work, begin))
  }

  private async send(args: RequestArgs, work: string, begin: string, finish = false): Promise<Rows[]> {
    // Keep request data out of the SQL text on managed Render. Slow bind logs
    // may still include parameters, so this is not a guarantee of log privacy.
    const managed = process.env.PLATFORM_DATABASE_LOG_POLICY === 'render-managed'
    const values = managed ? "select set_config('platform.args', $1::text, true) is not null" : valuesMessage(args)
    const params = managed ? [valuesJson(args)] : undefined
    const connection = this.scope?.connection ?? await this.sql.reserve()
    flight()
    let backstop: NodeJS.Timeout | undefined
    try {
      // Restore the login role before another request or DDL in this transaction.
      const end = this.scope && !finish
        ? 'set local role none; set local search_path to default; set local statement_timeout to default; release savepoint operation'
        : 'commit'
      const sent = [connection.unsafe(begin), connection.unsafe(values, params), connection.unsafe(work), connection.unsafe(end)]
      // The deadline ends the request inside the database (platform.tick); this cancels
      // it from outside one second later, should the database not have done so.
      backstop = setTimeout(() => sent[2].cancel?.(), (args.budgetMs ?? DEFAULT_BUDGET_MS) + 1000)
      const settled = await Promise.allSettled(sent)
      const failed = settled.find(s => s.status === 'rejected')
      if (failed) {
        // A conflict or stale snapshot can be retried in the same approval.
        if (this.scope && !finish) {
          flight()
          await connection.unsafe('rollback to savepoint operation; release savepoint operation')
        }
        throw (failed as PromiseRejectedResult).reason
      }
      const sets = (settled[2] as PromiseFulfilledResult<Rows | Rows[]>).value
      return (Array.isArray(sets[0]) ? sets : [sets]) as Rows[]
    } finally {
      clearTimeout(backstop)
      if (!this.scope) connection.release()
    }
  }

  // A conventional transaction as the login role, for work where the number of flights
  // does not matter: schema changes, provisioning, imports, the worker.
  async transaction<T>(run: (transaction: Transaction) => Promise<T>): Promise<T> {
    if (this.scope) {
      const { connection, started, committed } = this.scope
      if (!started || committed) throw new Error('No active approval')
      return run({ unsafe: async (text, values) => { flight(); return await connection.unsafe(text, values) as Rows } })
    }
    return this.governor.run(null, () => this.sql.begin(transaction => {
      const counted: Transaction = { unsafe: (text, values) => { flight(); return transaction.unsafe(text, values) } }
      flight(2)
      return run(counted)
    }))
  }

  // One statement outside any transaction, as the login role (applying schema.sql, tests).
  async run(text: string, values?: unknown[]): Promise<Rows> {
    flight()
    if (this.scope) throw new Error('Unscoped SQL in approval')
    return this.sql.unsafe(text, values)
  }
}
