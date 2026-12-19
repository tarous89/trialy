// Paging of the workspace log. The log is append-only and ordered by `seq`, its primary
// key, so a page is read by position (keyset) and never by counting past earlier rows.
//
// The Logs screen pages with `offset` and echoes the `before` value of the previous answer
// (src/shared/LogsPanel.tsx: Previous, Next, and the export loop). `before` therefore
// carries, after the time of the first read, what the next request needs: the newest row
// of the snapshot, the total (it cannot change inside a snapshot of an append-only log),
// and where the page just read began and ended. A request for the page after or before
// that one becomes a seek on `seq`. Nothing is kept on the server.
//
// A caller that sends a plain time as `before`, or an offset the cursor does not lead to,
// still gets its page: the snapshot is then `at <= before` and the offset is skipped.
import crypto from 'node:crypto'

export type Anchor = { head: number; total: number; offset: number; next: number; first: number; last: number }
export type Snapshot = { time?: string; anchor?: Anchor; key?: string }

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/
const TOKEN = /^([^#]+)#(\d{1,16})\.(\d{1,16})\.(\d{1,16})\.(\d{1,16})\.(\d{1,16})\.(\d{1,16})\.([0-9a-f]{12})$/

export const isTime = (value: unknown): value is string => typeof value === 'string' && TIME.test(value) && !Number.isNaN(Date.parse(value))

// The filters and the reader a cursor belongs to: positions mean nothing under other filters.
export const cursorKey = (parts: unknown): string => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12)

export function readBefore(value: unknown): Snapshot | null {
  if (value === undefined) return {}
  if (isTime(value)) return { time: value }
  const found = typeof value === 'string' ? TOKEN.exec(value) : null
  if (!found || !isTime(found[1])) return null
  const [head, total, offset, next, first, last] = found.slice(2, 8).map(Number)
  return { time: found[1], anchor: { head, total, offset, next, first, last }, key: found[8] }
}

export const writeBefore = (time: string, anchor: Anchor, key: string): string =>
  `${time}#${[anchor.head, anchor.total, anchor.offset, anchor.next, anchor.first, anchor.last].join('.')}.${key}`

// How the rows of one page are found.
export type Seek =
  | { kind: 'newest' }                   // the first page
  | { kind: 'older'; than: number }      // the page after the one the cursor describes
  | { kind: 'from'; seq: number }        // the same page again
  | { kind: 'newer'; than: number }      // the page before it, read upwards
  | { kind: 'skip'; offset: number }     // no cursor leads here

export function seek(offset: number, limit: number, anchor: Anchor | undefined): Seek {
  if (offset === 0) return { kind: 'newest' }
  if (anchor && anchor.last > 0) {
    if (offset === anchor.next) return { kind: 'older', than: anchor.last }
    if (offset === anchor.offset) return { kind: 'from', seq: anchor.first }
    if (offset + limit === anchor.offset) return { kind: 'newer', than: anchor.first }
  }
  return { kind: 'skip', offset }
}
