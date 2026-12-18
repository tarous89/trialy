// Plans and limits (5.4). A plan belongs to an organization; the numbers live in
// platform.plans and are enforced by the claim functions of schema/20-account.sql inside
// the request that would pass a limit. This module reads them and names the refusal.
import type { Database } from '../db/database.js'
import { fail, STATE, stateOf } from '../db/errors.js'

export type LimitName = 'external_emails' | 'apps' | 'members' | 'storage'
export type Plan = { id: string; name: string; priceCents: number | null; currency: string; limits: Record<'externalEmails' | 'apps' | 'members' | 'storage', number | null> }
export type OrgPlan = {
  plan: string
  limits: Plan['limits']
  usage: Record<'externalEmails' | 'apps' | 'members' | 'storage', number>
  billing: { subscribed: boolean; status: string | null; renewsAt: string | null; endsAtPeriodEnd: boolean } | null
}

const PLANS_SQL = `select coalesce(json_agg(json_build_object('id', id, 'name', name, 'priceCents', price_cents, 'currency', currency,
  'limits', json_build_object('externalEmails', external_emails_per_day, 'apps', max_apps, 'members', max_members, 'storage', storage_bytes)) order by position), '[]'::json) as r
  from platform.plans`

// The organization's plan and use, with the list of plans. One flight. Only a member of
// the organization may read it.
export async function readPlans(db: Database, userId: string, orgId: string): Promise<{ current: OrgPlan; role: 'owner' | 'member'; plans: Plan[] }> {
  const [role, current, plans] = await db.control({ user: userId, principal: 'person', org: orgId }, [
    `select to_json(m.role) as r from platform.org_members m
       where m.org_id = (platform.args()->>'org')::uuid and m.user_id = platform.args()->>'user'`,
    `select to_json(platform.org_plan((platform.args()->>'org')::uuid)) as r
       where platform.require(exists (select 1 from platform.org_members m where m.org_id = (platform.args()->>'org')::uuid and m.user_id = platform.args()->>'user'), 'not_found')`,
    PLANS_SQL,
  ])
  return { current: current as OrgPlan, role: role as 'owner' | 'member', plans: plans as Plan[] }
}

const SENTENCE: Record<LimitName, (max: number, plan: string) => string> = {
  external_emails: (max, plan) => `Your ${plan} plan allows ${max} emails a day to people outside your organization.`,
  apps: (max, plan) => `Your ${plan} plan allows ${max} apps.`,
  members: (max, plan) => `Your ${plan} plan allows ${max} team members.`,
  storage: (max, plan) => `Your ${plan} plan allows ${formatBytes(max)} of file storage.`,
}
const PLAN_NAMES: Record<string, string> = { free: 'Free', startup: 'Startup', business: 'Business', enterprise: 'Enterprise' }

export function formatBytes(bytes: number): string {
  const gb = bytes / 2 ** 30
  return gb >= 1 ? `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB` : `${Math.round(bytes / 2 ** 20)} MB`
}

// PV007 → the error `plan_limit` with {limit, max, used, plan} (5.4 item 6). The message
// holds no price and no offer; where the person can act on it is added by the interface.
export function refuseForPlan(error: unknown): never {
  if (stateOf(error) !== STATE.planLimit) throw error
  let detail: { limit: LimitName; max: number; used: number; plan: string }
  try { detail = JSON.parse((error as Error).message) } catch { throw error }
  const plan = PLAN_NAMES[detail.plan] ?? detail.plan
  return fail(402, 'plan_limit', SENTENCE[detail.limit]?.(detail.max, plan) ?? 'Your plan does not allow this.', detail)
}
