import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { NewColumn } from './ddl.js'

export type Role = { role:string; label:string; contract:string; optional:boolean; readOnly:boolean; fields:NewColumn[] }
export type Template = { id:string; name:string; version:string; description:string; source:string; defaults:Record<string,unknown>; roles:Role[]; digest:string }

const read = (file:string) => JSON.parse(fs.readFileSync(file, 'utf8'))
const sha = (s:string) => createHash('sha256').update(s).digest('hex')

// Build time only. Never accept a file path or a template body from an installation request.
export function buildTemplates(root:string): Template[] {
  const availability = read(path.join(root,'catalog-availability.json')).apps
  const installers = read(path.join(root,'catalog-installers.json'))
  const entries: Template[] = []
  for (const [key, file] of Object.entries(installers)) {
    const [id, original] = key.split('@')
    if (!availability[id]?.platform) continue
    const app = read(path.join(root,'apps',id+'-'+original+'.json'))
    if (!app.source.startsWith("'use trialagents v2'")) continue
    const schema = read(path.resolve(root,'..',String(file)))
    const roles = Object.entries(schema).map(([role, r]:[string,any]) => ({
      role, label:r.name, contract:r.contract, optional:!!r.optional, readOnly:!!(r.readOnly || r.integration),
      fields:r.fields.map((f:any) => ({key:f.key,label:f.name,kind:f.kind,required:!!f.required,multiple:!!f.multiple,choices:f.options})),
    }))
    const version = original.replace(/\.0$/, '.1')
    const source = app.source
      .replace(/<p[^>]*>[^<]*<a [^>]*href="platform:automations"[^>]*>[^<]*<\/a>[^<]*<\/p>/gi,'')
      .replace(/<a [^>]*href="platform:automations"[^>]*>[^<]*<\/a>/gi,'')
      .replace(/, or let the scheduled scan run \(set up in Automations\)|, wait for the scheduled scan|, or wait for the scheduled scan/g,'')
      .replace('The optional monthly exchange-rate automation can add them for you.', 'Enter each rate here.')
      .replace('One report per weekly research run. Change or pause it in Automations.', 'Research reports you or your assistant add.')
      .replace(/Each Monday Claude or ChatGPT writes a short digest[^<]*/g,'Add a report yourself or ask your assistant to prepare one.')
      .replaceAll(' Pause its scheduled-draft automation in Automations too.', '')
      .replace(' To change when the agenda draft runs, update the "Agenda and pre-read draft" automation in Automations too.', '')
      .replace(' If the plan has a scheduled-draft automation, update its timing in Automations too.', '')
      .replace('Set up its scheduled draft in Automations (Scheduled email update), or ask Claude or ChatGPT.', 'Ask your assistant to draft an update.')
      .replace(' Its agenda and pre-read draft arrives "+LEAD+" days before it when the automation is on, or ask Claude or ChatGPT.', ' Ask your assistant to draft the agenda.')
      .replace(' and automations","mode"', '","mode"')
      .replace('Its scheduled draft is set up in Automations, not here.', 'Prepare the draft on request.')
      .replace(/,automation:"scheduled_draft [^"]*"/g,'')
      .replace(/,automations:\{install:\[[^\]]*\],per_plan:"scheduled_draft",where:"[^"]*"\}/g,'')
      .replace('The research automation saves this text as its report and sends it to the team', 'Review this report with your team')
    if (/platform:automations|tools\.call\(['"](?:actions|functions)\./.test(source)) throw Error('Automation dependency in '+id)
    const description = id.endsWith('-radar')
      ? 'Track '+app.name.replace(' Radar','').toLowerCase()+' research, sources and events. Add findings yourself or ask your assistant.'
      : app.description.split(/(?<=[.!?])\s+/).filter((s:string)=>!/automat|scheduled|weekly|digest/i.test(s)).join(' ')
    const data = {id,version,name:app.name,description,defaults:app.defaults,roles,source}
    entries.push({...data,digest:sha(JSON.stringify(data))})
  }
  if (entries.length!==16 || new Set(entries.map(t=>t.id)).size!==16) throw Error('Expected the 16 approved v2 catalog apps')
  return entries
}

export function templatesFor(directory:string): Template[] {
  const file = path.join(directory,'catalog.json')
  return fs.existsSync(file) ? read(file) : buildTemplates(path.resolve(directory,'../../../templates'))
}
