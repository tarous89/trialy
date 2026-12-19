// Records what the CURRENT server answers to every kept operation of the interface (TECHNICAL_SCOPE.md §14.3, step 1).
// The new router is later compared against these pairs by keys and value types.
//
//   APP_DESIGN_CHECKS=off node --no-wasm-code-gc --import tsx scripts/record-fixtures.ts
//
// FIXTURE_AREAS=access,logs limits the run to some areas (for development; the README is then not rewritten).
import {mkdir,writeFile} from 'node:fs/promises';
import {createHarness} from './fixtures/harness.js';
import {seedScenario} from './fixtures/scenario.js';
import {writeReadme} from './fixtures/readme.js';
import type {Area} from './fixtures/flows.js';
import {appsHome} from './fixtures/area-apps-home.js';
import {database} from './fixtures/area-database.js';
import {access} from './fixtures/area-access.js';
import {logs} from './fixtures/area-logs.js';
import {assistantPlumbing} from './fixtures/area-assistant-plumbing.js';
import {previewsData} from './fixtures/area-previews-data.js';
import {previewsWorkspace} from './fixtures/area-previews-workspace.js';
import {previewsLegacy} from './fixtures/area-previews-legacy.js';
import {peopleAccount} from './fixtures/area-people-account.js';
import {appRuntime} from './fixtures/area-app-runtime.js';
import {templatesInstall} from './fixtures/area-templates-install.js';
import {documents} from './fixtures/area-documents.js';
import {connectors} from './fixtures/area-connectors.js';
import {exchange} from './fixtures/area-exchange.js';

// The rebuild always runs with simple apps on. The rest keeps the old server quiet and offline.
Object.assign(process.env,{SIMPLE_APPS_ENABLED:'true',NODE_ENV:'test',APP_DESIGN_CHECKS:'off',APP_NOTIFICATION_EMAILS_ENABLED:'false'});
const OUT='tests/fixtures/platform/recorded';
// In the order of priority of the task: each area sees the state the earlier ones left behind.
const AREAS:[string,Area][]=[['apps-home',appsHome],['database',database],['access',access],['logs',logs],['assistant-plumbing',assistantPlumbing],['previews-data',previewsData],['previews-workspace',previewsWorkspace],['previews-legacy',previewsLegacy],['people-account',peopleAccount],['app-runtime',appRuntime],['templates-install',templatesInstall],['documents',documents],['connectors',connectors],['exchange',exchange]];

const only=process.env.FIXTURE_AREAS?.split(',');
const h=await createHarness(),scenario=await seedScenario(h);
try{
 for(const [name,run] of AREAS){if(only&&!only.includes(name))continue;h.area(name);await run(h,scenario);}
 await mkdir(OUT,{recursive:true});
 for(const [name,entries] of h.records){
  await writeFile(`${OUT}/${name}.json`,JSON.stringify(entries,null,1)+'\n');
  if(process.env.FIXTURE_SUMMARY)for(const e of entries)console.log(`${name} | ${e.status} | ${e.op} | ${e.actor} | ${e.case} | ${summary(e.response)}`);
 }
 if(!only)await writeReadme(OUT,h.records,h.truncated);
 console.log([...h.records].map(([name,entries])=>`${name}: ${entries.length}`).join(', '));
}finally{await h.close();}

function summary(body:any):string{
 if(Array.isArray(body))return `[${body.length}] ${body[0]&&typeof body[0]==='object'?Object.keys(body[0]).join(','):''}`;
 if(body&&typeof body==='object')return body.error?`${body.error}: ${body.message}`:Object.keys(body).join(',');
 return JSON.stringify(body);
}
