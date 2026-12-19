// Writes README.md next to the recorded files: how they were produced, counts, and one coverage line for every CORE
// operation, change kind and kept endpoint of appendix A (read from the appendix itself, so the table cannot drift).
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import type {Recorded} from './harness.js';
import {CONTRADICTIONS,NOT_DRIVEN,WIDGET_ONLY} from './readme-notes.js';

const APPENDIX='docs/scopes/platform-rebuild-2026-12-17/appendix-a-ui-operations.md';
const cells=(line:string)=>line.replace(/\\\|/g,'¦').split('|').map(c=>c.trim());
const text=(cell:string)=>cell.replace(/¦/g,'\\|');

export async function writeReadme(out:string,records:Map<string,Recorded[]>,truncated:Set<string>){
 const lines=(await readFile(APPENDIX,'utf8')).split('\n'),all=[...records.values()].flat();
 const section=(from:string,to:string)=>{const i=lines.findIndex(l=>l.startsWith(from)),j=lines.findIndex((l,k)=>k>i&&l.startsWith(to));return lines.slice(i,j);};
 const byOp=new Map<string,number>(),byKind=new Map<string,number>();
 const kinds=(v:any):void=>{if(Array.isArray(v))v.forEach(kinds);else if(v&&typeof v==='object'){if(typeof v.kind==='string')byKind.set(v.kind,(byKind.get(v.kind)??0)+1);Object.values(v).forEach(kinds);}};
 for(const e of all){byOp.set(e.op,(byOp.get(e.op)??0)+1);kinds(e.input);}
 const cases=(n:number)=>`recorded (${n} case${n===1?'':'s'})`;

 // Section 2: operations. CORE rows always; EXCHANGE rows only when something was recorded.
 const operations:string[]=[];let core=0,coreRecorded=0;
 for(const line of section('## 2. Operations','### 2a')){
  const c=cells(line);if(c.length<12||!c[1]!.startsWith('`'))continue;
  const name=c[1]!.replace(/`/g,''),kind=c[10]!,n=byOp.get(name)??0;
  if(kind.includes('AUTOMATION-ONLY')||kind.includes('EXCHANGE')&&!n)continue;
  const alias=WIDGET_ONLY[name],viaCount=alias?.via?byOp.get(alias.via)??0:0;
  if(kind.includes('CORE')){core++;if(n||viaCount)coreRecorded++;}
  const result=n?cases(n):alias?.via&&viaCount?`recorded through its website endpoint \`${alias.via}\` (${viaCount} case${viaCount===1?'':'s'}); the widget tool itself is not driven`:`not recorded: ${alias?.reason??'no area drives it'}`;
  operations.push(`| \`${name}\` | ${c[2]} | ${kind.replace(/\*/g,'')} | ${result} |`);
 }
 // Section 2b: change kinds sent through the generic prepare operations.
 const kindRows:string[]=[];
 for(const line of section('### 2b','### 2c')){
  const c=cells(line);if(c.length<4||!c[1]!.startsWith('`')||!c[3]!.includes('CORE'))continue;
  for(const [,kind] of c[1]!.matchAll(/`([a-z_]+)`/g)){const n=byKind.get(kind!)??0;kindRows.push(`| \`${kind}\` | ${c[3]} | ${n?cases(n):'not recorded: no area drives it'} |`);}
 }
 // Sections 3a and 3b: endpoints the interface fetches directly.
 const endpoints:string[]=[];
 for(const line of section('### 3a','### 3c')){
  const c=cells(line);if(c.length<6||!/^(GET|POST|PUT|PATCH|DELETE)$/.test(c[1]!)||!c[5]!.includes('CORE'))continue;
  let path=c[2]!.replace(/`/g,'').split(/[?[…]/)[0]!.replace(/^W\//,'/api/workspaces/:w/');if(!path.startsWith('/api'))path='/api'+path;
  const match=new RegExp('^'+path.replace(/:[A-Za-z]+/g,'[^/?]+')+'$'),n=all.filter(e=>e.method===c[1]&&match.test(e.path.split('?')[0]!)).length;
  endpoints.push(`| ${c[1]} | ${text(c[2]!)} | ${c[5]} | ${n?cases(n):'not recorded: no area drives it'} |`);
 }
 let commit='unknown';try{commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();}catch{}
 const total=all.length,statuses=new Map<number,number>();for(const e of all)statuses.set(e.status,(statuses.get(e.status)??0)+1);

 const md=`# Recorded answers of the current server

These files are step 1 of §14.3 of \`docs/scopes/platform-rebuild-2026-12-17/TECHNICAL_SCOPE.md\`: request/response pairs of the
server as it is **before** the rebuild, for every kept operation of the interface listed in \`appendix-a-ui-operations.md\`.
The new router is compared against them by keys and value types.

## How they were produced

\`\`\`
APP_DESIGN_CHECKS=off node --no-wasm-code-gc --import tsx scripts/record-fixtures.ts
\`\`\`

- Source commit: \`${commit}\` (the recorder reads the working tree; the old server, its tests and migrations were not changed).
- The recorder builds the old Express application in-process (\`baseApp\`, \`addApi\`, \`errors\` of \`src/server/app.ts\`) on PGlite
  with every migration and \`ops/runtime-role.sql\`, as the restricted \`trialy_runtime\` role. Requests go through \`supertest\`;
  no port is opened and nothing outside the process is contacted.
- Operations are sent through \`foundationClient\` of \`src/web/foundation-client.ts\`, so method, path and body are exactly what
  the website sends. Endpoints the interface fetches directly are recorded under the name \`METHOD /pattern\`.
- Sign-in is replaced by a stand-in with the answers of the real session middleware: \`401 unauthenticated\` without a person,
  \`403 csrf\` when a request that is not a GET lacks the token.
- Environment set by the script itself: \`SIMPLE_APPS_ENABLED=true\`, \`NODE_ENV=test\`, \`APP_DESIGN_CHECKS=off\`,
  \`APP_NOTIFICATION_EMAILS_ENABLED=false\`. No key of any kind is needed. No payment key is set (checkout answers 503). The
  connector area generates a random storage key for its own run and removes it again.
- Development helpers: \`FIXTURE_AREAS=access,logs\` records only some areas (this README is then not rewritten);
  \`FIXTURE_SUMMARY=1\` prints one line per case.
- Identifiers and timestamps are new on every run; statuses, keys and value types are stable. Compare by shape, not by value.

## Scenario

Two organizations. "Helix Therapeutics": Olivia Owner (owner), Marco Member (editor limited to three tables), Carla Colleague
(editor of everything), an invited person. "Outsider Labs": Nadia Nonmember (owner; not a member of the first organization;
Olivia is a viewer there). Tables Companies, Contacts, Studies (every field kind) and Salaries (hidden from Marco), with
archived records; one stored document; two projects; a standard tracker, two code apps and an archived app; access rules,
an invitation and logged activity. All names and addresses are synthetic (\`@example.invalid\`).
Areas run in the order below and each one sees what the earlier ones changed.

## Files

Each file is an array of \`{case, op, actor, method, path, input, status, response}\` (\`headers\` when a case sends special ones,
\`note\` when the response was shortened).

| file | cases |
|---|---|
${[...records].map(([name,entries])=>`| \`${name}.json\` | ${entries.length} |`).join('\n')}
| **total** | **${total}** |

Statuses: ${[...statuses].sort((a,b)=>a[0]-b[0]).map(([s,n])=>`${s} × ${n}`).join(', ')}.

Responses over 40 000 characters keep their structure, but every string longer than 200 characters is cut to its first 200
characters followed by \`…(<length>)\`; those entries carry a \`note\`. Responses that are not JSON (images, app code, downloads)
are recorded as \`{contentType, length, cacheControl?}\`.
${truncated.size?`\nShortened (${truncated.size}): ${[...truncated].map(t=>`\`${t}\``).join('; ')}.\n`:''}
## Coverage: operations (appendix A §2)

${coreRecorded} of ${core} CORE operations are recorded. AUTOMATION-ONLY operations are out of scope and not listed; EXCHANGE
operations are listed only where something was recorded.

| operation | area | class | result |
|---|---|---|---|
${operations.join('\n')}

## Coverage: change kinds (appendix A §2b)

Counted wherever the kind appears in a recorded input (the \`operation\` of a prepare call, or a change inside one).

| kind | class | result |
|---|---|---|
${kindRows.join('\n')}

## Coverage: endpoints fetched directly (appendix A §3a, §3b)

| method | path | class | result |
|---|---|---|---|
${endpoints.join('\n')}

## Not recorded, and why

${NOT_DRIVEN.map(l=>`- ${l}`).join('\n')}

## Where the old server differs from appendix A

${CONTRADICTIONS.map(l=>`- ${l}`).join('\n')}
`;
 await writeFile(`${out}/README.md`,md);
}
