// The governor of section 4: the Platform shares Intel's pool of five connections with the
// sibling apps, so it holds at most three at once, and one workspace at most two. A
// request that gets none within two seconds is refused with a retryable `busy`.
import { fail } from './errors.js'

export type Limits = { total: number; perWorkspace: number; waitMs: number }
export const DEFAULT_LIMITS: Limits = { total: 3, perWorkspace: 2, waitMs: 2000 }

type Waiter = { workspace: string | null; grant: () => void }

export class Governor {
  private held = 0
  private perWorkspace = new Map<string, number>()
  private queue: Waiter[] = []
  refused = 0

  constructor(private limits: Limits = DEFAULT_LIMITS) {}

  private free(workspace: string | null): boolean {
    return this.held < this.limits.total && (workspace === null || (this.perWorkspace.get(workspace) ?? 0) < this.limits.perWorkspace)
  }

  private take(workspace: string | null): void {
    this.held++
    if (workspace !== null) this.perWorkspace.set(workspace, (this.perWorkspace.get(workspace) ?? 0) + 1)
  }

  private give(workspace: string | null): void {
    this.held--
    if (workspace !== null) {
      const left = (this.perWorkspace.get(workspace) ?? 1) - 1
      if (left) this.perWorkspace.set(workspace, left); else this.perWorkspace.delete(workspace)
    }
    // first come, first served among those that can run now
    for (let n = 0; n < this.queue.length && this.held < this.limits.total;) {
      const waiter = this.queue[n]
      if (this.free(waiter.workspace)) { this.queue.splice(n, 1); this.take(waiter.workspace); waiter.grant() } else n++
    }
  }

  async run<T>(workspace: string | null, work: () => Promise<T>): Promise<T> {
    // Whoever is still queued after a release cannot run now, so a newcomer that can run
    // takes nothing from them.
    if (this.free(workspace)) this.take(workspace)
    else await this.wait(workspace)
    try { return await work() } finally { this.give(workspace) }
  }

  private wait(workspace: string | null): Promise<void> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { workspace, grant: () => { clearTimeout(timer); resolve() } }
      const timer = setTimeout(() => {
        this.queue.splice(this.queue.indexOf(waiter), 1)
        this.refused++
        try { fail(503, 'busy', 'The service is busy. Try again in a moment.', { retryable: true }) } catch (error) { reject(error) }
      }, this.limits.waitMs)
      this.queue.push(waiter)
    })
  }
}
