import {addTemplateCardRoute} from './apps.js';
import {platformFrontDoor} from './platform-front-door.js';
import {platformInformation} from '../../app/shared/platform-information.js';
import {addWidgetPartRoute} from './widget-parts.js';
import {importReport} from '../domain/import-report.js';
import {withResponseCancellation} from './response-cancellation.js';
import {recordUxTiming} from './ux-timing.js';
import {homeRevision} from '../workspace/home-revision.js';
import {CLAUDE_MCP_PATH} from './local-oauth.js';
import {addSubscription} from './subscription.js';
import {addPublicAppServices} from './app-services.js';
import {bundledAppFont} from '../workspace/design-quality.js';
import {frameVersion} from '../workspace/frame-url.js';
import {appPublicUrl,oauthPublicUrl} from '../shared/public-url.js';
import {createRequestMetrics,metricSummary,withRequestMetrics} from '../db/metrics.js';
import {withReadBatch} from '../db/database.js';
import {AccessGrid} from '../domain/access-grid.js';
import {AssistantLevelSettings} from '../domain/assistant-levels.js';
import {AccessManagement} from '../domain/access-management.js';
import {accountCatalog} from '../workspace/catalog.js';
import {accountHome,homeSnapshots} from '../workspace/home.js';
import {frontendFrameDocument,framePolicy} from '../shared/frontend-frame.js';
import {addFoundationApi} from './foundation.js';
import {addWaitingReviewsApi} from './waiting-reviews.js';
import {addReviews} from './reviews.js';
import {addInvitations} from './invitations.js';
import {addExternal} from './external.js';
import {addExternalExchange} from './external-exchange.js';
import express, { type RequestHandler, type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import { rateLimit } from 'express-rate-limit';
import { z, ZodError } from 'zod';
import { randomUUID } from 'node:crypto';
import { AppError, id, recordQuerySchema, fieldChangeQuerySchema } from '../shared/schema.js';
import { Service } from '../domain/service.js';
import {MemberRemoval} from '../domain/member-removal.js';
import {Organization} from '../domain/organization.js';
import {inspectionHtml} from '../domain/inspection.js';
import { templates } from '../domain/templates.js';
/** requestsPerMinute: the per-address request limit. Production uses the default; only the browser-test fixture, whose
 * whole suite arrives from one address, passes a higher number. */
export function baseApp(requestsPerMinute=180) {
 const frontDoor=platformFrontDoor();
 const app=express();app.disable('x-powered-by');app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],imgSrc:["'self'","data:","blob:"],frameSrc:["'self'",...new Set([new URL(appPublicUrl()).origin,oauthPublicUrl()]),"blob:"],frameAncestors:["'self'"]}}}));
 app.use(frontDoor);
 // L4.2 (docs/scopes/LOADING_SPEED_2026-11-22.md): responses are compressed (Brotli or gzip, as the browser or host asks),
 // except event streams, which must reach the client as they are written, and bodies under 1 KB. Compression never changes
 // what is cached: private and access-dependent answers stay no-store.
 app.use(compression({threshold:1024,filter:(req,res)=>!/^text\/event-stream/i.test(String(res.getHeader('Content-Type')??''))&&compression.filter(req,res)}));
 // Public stateless frame shell. HTTP sandbox also protects direct navigation.
 let frameDocument:Promise<string>|null=null;
 app.get('/frontend/frame',async(req,res)=>{
  res.removeHeader('X-Frame-Options');res.set('Content-Security-Policy',`sandbox allow-scripts${process.env.SIMPLE_APPS_ENABLED==='true'?' allow-popups allow-popups-to-escape-sandbox':''}; ${framePolicy()}`);
  // P2 (4.7): the fingerprinted address is cached for good; the bare address (older clients) is revalidated.
  res.set('Cache-Control',req.query.v===frameVersion()?'public, max-age=31536000, immutable':'public, max-age=0, must-revalidate');res.set('Cross-Origin-Resource-Policy','cross-origin');res.type('html').send(await (frameDocument??=frontendFrameDocument(bundledAppFont)));
 });
 app.use(express.json({verify:(req,_res,buffer)=>{if(req.url==='/notifications/webhook')(req as any).rawBody=Buffer.from(buffer);},limit:'36mb'}));app.use(rateLimit({windowMs:60000,limit:requestsPerMinute,standardHeaders:'draft-8',legacyHeaders:false,skip:req=>req.path===CLAUDE_MCP_PATH&&!!req.get('authorization')}));
 app.use((req,res,next)=>{
  const requestId=randomUUID(),path=req.path,started=performance.now(),metrics=createRequestMetrics();res.set('X-Request-ID',requestId);
  res.on('finish',()=>{if(process.env.NODE_ENV!=='test'){
   const mcp=path==='/mcp'||path===CLAUDE_MCP_PATH;
   console.log(JSON.stringify({requestId,method:req.method,path,
    ...(mcp&&['events/list','events/subscribe','events/unsubscribe'].includes(req.body?.method)?{mcpMethod:req.body.method}:{}),
    ...(mcp&&req.body?.method==='tools/call'&&['run_component_frontend','read_app_data','read_app_code','set_app_context','save_app_records','undo_app_change','prepare_tool_layout','confirm_workspace_change','read_project_component','check_component_access','read_account_home','check_account_home','read_home_snapshots'].includes(req.body.params?.name)?{tool:req.body.params.name}:{}),
    durationMs:Math.round(performance.now()-started),...metricSummary(metrics),status:res.statusCode,time:new Date().toISOString()}));
  }});withRequestMetrics(metrics,()=>withReadBatch(next));
 });
 // L4.5: the plugin widget's second part, public code loaded by the widget right after its first screen.
 addWidgetPartRoute(app);
 app.get(/^\/(about|connectors|support|privacy|terms)\/?$/, (req,res,next)=>{
  const page=platformInformation(req.params[0]);
  if(!page)return next();
  if('location' in page)return res.redirect(302,page.location);
  return res.type('html').send(page.html);
 });
 app.get('/health',(_req,res)=>res.json({status:'ok',service:'trialy'}));return app;
}
export function addApi(app:express.Express,s:Service,human:RequestHandler) {
 addPublicAppServices(app,s.db,human);
 addExternal(app,s,human);
 addExternalExchange(app,s);
 addInvitations(app,s,human);
 // L2.5: the app frame's address, so the Apps page can prepare it while idle (relative: same origin, cached by version).
 app.get('/api/config',(_req,res)=>res.json({frameUrl:'/frontend/frame?v='+frameVersion(),simpleApps:process.env.SIMPLE_APPS_ENABLED==='true',brand:process.env.BRAND_NAME??'TrialAgents',demo:process.env.LOCAL_DEMO==='true'&&process.env.NODE_ENV!=='production'}));
 // L3.3: catalog card images for the plugin widget, before sign-in is required (catalog pictures, no account data).
 if(process.env.SIMPLE_APPS_ENABLED==='true')addTemplateCardRoute(app,s.db);
 app.use('/api',human);app.use('/api',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 addSubscription(app,s);
 addReviews(app,s);
 addFoundationApi(app,s);
 addWaitingReviewsApi(app,s);
 app.post('/api/account/profile',async(req,res)=>{const v=z.object({firstName:z.string().trim().min(1).max(100),lastName:z.string().trim().min(1).max(100)}).strict().parse(req.body);const u=(await s.db.query("UPDATE users SET first_name=$2,last_name=$3,name=$2||' '||$3 WHERE id=$1 RETURNING id,name,email,first_name,last_name",[req.actor!.userId,v.firstName,v.lastName])).rows[0];res.json(u);});
 app.post('/api/account/initialize',async(req,res)=>res.json({workspaces:await s.ensureAccount(req.actor!)}));
 app.post('/api/account/schema',async(req,res)=>res.json(await accountCatalog(s.db,req.actor!,req.body)));
 app.get('/api/account/access',async(req,res)=>res.json(await new AccessGrid(s.db).directory(req.actor!)));
 app.get('/api/workspaces/:workspaceId/access-grid/reviews/:reviewId',async(req,res)=>res.json(await new AccessGrid(s.db).draft(req.actor!,id.parse(req.params.workspaceId),id.parse(req.params.reviewId))));
 app.get('/api/workspaces/:workspaceId/access-grid',async(req,res)=>res.json(await new AccessGrid(s.db).read(req.actor!,id.parse(req.params.workspaceId),z.string().optional().parse(req.query.subject))));
 app.post('/api/workspaces/:workspaceId/access-grid',async(req,res)=>res.json(await new AccessGrid(s.db).save(req.actor!,id.parse(req.params.workspaceId),req.body)));
 app.get('/api/workspaces/:workspaceId/assistant-levels',async(req,res)=>res.json(await new AssistantLevelSettings(s.db).read(req.actor!,id.parse(req.params.workspaceId))));
 app.post('/api/workspaces/:workspaceId/assistant-levels/organization',async(req,res)=>res.json(await new AssistantLevelSettings(s.db).setMaximum(req.actor!,id.parse(req.params.workspaceId),req.body)));
 app.post('/api/workspaces/:workspaceId/assistant-levels/mine',async(req,res)=>res.json(await new AssistantLevelSettings(s.db).setMine(req.actor!,id.parse(req.params.workspaceId),req.body)));
 app.get('/api/account/home/revision',async(req,res)=>res.json(await homeRevision(s.db,req.actor!)));
 app.post('/api/account/home/snapshots',async(req,res)=>withResponseCancellation(res,async signal=>res.set('Cache-Control','no-store').json(await homeSnapshots(s.db,req.actor!,req.body,signal))));
 app.post('/api/account/home',async(req,res)=>withResponseCancellation(res,async signal=>res.json(await accountHome(s.db,req.actor!,req.body,signal))));
 // The same read by GET, so the website can start it alongside the account check. No effects.
 app.get('/api/account/home',async(req,res)=>withResponseCancellation(res,async signal=>{const q=z.object({offset:z.coerce.number().int().min(0).optional(),limit:z.coerce.number().int().min(1).max(100).optional(),query:z.string().max(200).optional(),projectId:z.string().max(100).optional(),kind:z.string().max(20).optional(),sort:z.string().max(20).optional()}).strict().parse(req.query);res.set('Cache-Control','no-store').json(await accountHome(s.db,req.actor!,q,signal));}));
 // P10: anonymous speed samples from signed-in sessions. Counted into daily histograms; nothing else is stored.
 app.post('/api/telemetry/ux',rateLimit({windowMs:60000,limit:30}),async(req,res)=>res.json(await recordUxTiming(s.db,req.body)));
 app.post('/api/support',rateLimit({windowMs:3600000,limit:10}),async(req,res)=>{const input=z.object({subject:z.string().trim().min(1).max(160),message:z.string().trim().min(1).max(5000)}).strict().parse(req.body);const requestId=randomUUID();await s.db.query('INSERT INTO support_requests(id,user_id,subject,message) VALUES($1,$2,$3,$4)',[requestId,req.actor!.userId,input.subject,input.message]);res.status(201).json({id:requestId});});
 app.get('/api/me',async(req,res)=>{const u=(await s.db.query('SELECT id,name,email,first_name,last_name FROM users WHERE id=$1',[req.actor!.userId])).rows[0];res.json({user:u,csrf:req.session?.csrf,workspaces:await s.workspaces(req.actor!)});});
 app.post('/api/workspaces',async(req,res)=>res.status(201).json(await s.createWorkspace(req.actor!,z.string().trim().min(1).max(100).parse(req.body.name))));
 app.get('/api/workspaces/:workspaceId/effective-access',async(req,res)=>res.json(await new AccessManagement(s.db).overview(req.actor!,id.parse(req.params.workspaceId))));
 app.get('/api/workspaces/:workspaceId/effective-access/:subject',async(req,res)=>res.json(await new AccessManagement(s.db).explain(req.actor!,id.parse(req.params.workspaceId),String(req.params.subject))));
 app.post('/api/workspaces/:workspaceId/effective-access',async(req,res)=>res.json(await new AccessManagement(s.db).update(req.actor!,id.parse(req.params.workspaceId),req.body)));
 app.get('/api/templates',(_req,res)=>res.json(templates));
 app.param('workspaceId',(req,_res,next,value)=>{id.parse(value);next();});
 app.get('/api/workspaces/:workspaceId/template-upgrades',async(req,res)=>res.json(await s.templateUpgrades(req.actor!,String(req.params.workspaceId))));
 app.get('/api/workspaces/:workspaceId/types/:typeId/references/:field',async(req,res)=>res.json(await s.referenceOptions(req.actor!,id.parse(req.params.workspaceId),id.parse(req.params.typeId),z.string().max(64).parse(req.params.field),z.string().max(500).default('').parse(req.query.q),z.coerce.number().int().min(0).default(0).parse(req.query.offset))));
 app.get('/api/workspaces/:workspaceId/types',async(req,res)=>res.json(await s.types(req.actor!,String(req.params.workspaceId))));
 app.get('/api/workspaces/:workspaceId/types/:typeId/records',async(req,res)=>{const opts=recordQuerySchema.parse(req.query);res.json(await s.records(req.actor!,String(req.params.workspaceId),id.parse(req.params.typeId),opts));});
 app.get('/api/workspaces/:workspaceId/records/:recordId/versions',async(req,res)=>res.json(await s.recordHistory(req.actor!,String(req.params.workspaceId),id.parse(req.params.recordId),z.coerce.number().int().min(0).default(0).parse(req.query.offset))));
 app.get('/api/workspaces/:workspaceId/documents/:versionId/text',async(req,res)=>res.json(await s.documentText(req.actor!,String(req.params.workspaceId),id.parse(req.params.versionId),z.coerce.number().int().min(0).default(0).parse(req.query.offset))));
 app.get('/api/workspaces/:workspaceId/types/:typeId/aggregate',async(req,res)=>res.json(await s.aggregate(req.actor!,String(req.params.workspaceId),id.parse(req.params.typeId),recordQuerySchema.extend({groupBy:z.string().optional(),metric:z.string().optional()}).parse(req.query))));
 app.get('/api/workspaces/:workspaceId/views',async(req,res)=>res.json(await s.views(req.actor!,String(req.params.workspaceId))));
 app.get('/api/workspaces/:workspaceId/previews',async(req,res)=>res.json(await s.pendingChanges(req.actor!,id.parse(req.params.workspaceId))));
 app.get('/api/workspaces/:workspaceId/field-changes',async(req,res)=>res.json(await s.fieldChanges(req.actor!,id.parse(req.params.workspaceId),fieldChangeQuerySchema.parse(req.query))));
 app.post('/api/workspaces/:workspaceId/import-check',async(req,res)=>res.json(await importReport(s,req.actor!,id.parse(req.params.workspaceId),req.body)));
 app.post('/api/workspaces/:workspaceId/previews',async(req,res)=>res.status(201).json(await s.preview(req.actor!,String(req.params.workspaceId),req.body)));
 app.post('/api/previews/:previewId/commit',async(req,res)=>{const body=z.object({digest:z.string().length(64),confirmed:z.literal(true)}).parse(req.body);res.json(await s.commit(req.actor!,id.parse(req.params.previewId),body.digest));});
 app.delete('/api/previews/:previewId',async(req,res)=>res.json(await s.discard(req.actor!,id.parse(req.params.previewId))));
 app.get('/api/receipts/:previewId',async(req,res)=>res.json(await s.receipt(req.actor!,id.parse(req.params.previewId))));
 app.get('/api/workspaces/:workspaceId/documents',async(req,res)=>res.json(await s.documents(req.actor!,String(req.params.workspaceId))));
 app.post('/api/workspaces/:workspaceId/documents/preview',async(req,res)=>{
  const f=z.object({filename:z.string().min(1).max(250),mime:z.string().min(1).max(150),base64:z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/),ai:z.boolean().default(true),documentId:id.optional(),expectedVersion:z.number().int().min(0).optional()}).parse(req.body);
  res.json(await s.previewFile(req.actor!,String(req.params.workspaceId),{...f,bytes:Buffer.from(f.base64,'base64')}));
 });
 app.get('/api/workspaces/:workspaceId/documents/:versionId/download',async(req,res)=>{
  const d=await s.original(req.actor!,String(req.params.workspaceId),id.parse(req.params.versionId));res.set('Content-Type','application/octet-stream');res.set('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(d.filename)}`);res.send(d.bytes);
 });
 app.get('/api/workspaces/:workspaceId/search',async(req,res)=>res.json(await s.search(req.actor!,String(req.params.workspaceId),z.string().min(1).max(500).parse(req.query.q))));
 app.get('/api/workspaces/:workspaceId/policy',async(req,res)=>res.json(await s.workspacePolicy(req.actor!,String(req.params.workspaceId))));
 app.post('/api/workspaces/:workspaceId/documents/:versionId/acknowledge',async(req,res)=>{const b=z.object({meaning:z.string().trim().min(1).max(1000),confirmed:z.literal(true)}).parse(req.body);res.json(await s.acknowledgeDocument(req.actor!,String(req.params.workspaceId),id.parse(req.params.versionId),b.meaning));});
 app.post('/api/workspaces/:workspaceId/documents/:versionId/review',async(req,res)=>{const b=z.object({expectedVersion:z.number().int().min(-1),state:z.enum(['in_review','approved']),meaning:z.string().trim().min(1).max(1000),confirmed:z.literal(true)}).parse(req.body);res.json(await s.reviewDocument(req.actor!,String(req.params.workspaceId),id.parse(req.params.versionId),b.expectedVersion,b.state,b.meaning));});
 app.get('/api/workspaces/:workspaceId/history',async(req,res)=>res.json(await s.history(req.actor!,String(req.params.workspaceId),z.object({offset:z.coerce.number().int().min(0).optional(),action:z.string().max(100).optional(),actorId:id.optional()}).parse(req.query))));
 app.post('/api/workspaces/:workspaceId/ai-access',async(req,res)=>res.json(await s.setAi(req.actor!,String(req.params.workspaceId),z.boolean().parse(req.body.enabled))));
 app.get('/api/workspaces/:workspaceId/access-rules',async(req,res)=>res.json(await s.accessRules(req.actor!,String(req.params.workspaceId))));
 app.post('/api/workspaces/:workspaceId/access-rules',async(req,res)=>{const input=z.object({expectedVersion:z.number().int().min(0),aiHiddenTypes:z.array(id).max(500),folder:z.object({name:z.string().min(1).max(100),allowedUsers:z.array(id).max(500).nullable(),ai:z.boolean()}).optional(),document:z.object({documentId:id,allowedUsers:z.array(id).max(500).nullable(),ai:z.boolean(),expectedVersion:z.number().int().min(-1)}).optional()}).parse(req.body);res.json(await s.setAccessRules(req.actor!,String(req.params.workspaceId),input));});
 app.get('/api/workspaces/:workspaceId/members',async(req,res)=>res.json(await s.members(req.actor!,String(req.params.workspaceId))));
 app.post('/api/workspaces/:workspaceId/members',async(req,res)=>{const p=z.object({userId:id,role:z.enum(['editor','viewer','inspector']),hiddenFields:z.array(z.string().max(160)).max(10000).optional(),allowedTypes:z.array(id).nullable(),ai:z.boolean()}).parse(req.body);res.json(await s.share(req.actor!,String(req.params.workspaceId),p.userId,p.role,p.hiddenFields??null,p.allowedTypes,p.ai));});
 // A11: removing a team member takes them out of the organization; the preview says what will happen first.
 app.get('/api/workspaces/:workspaceId/members/:userId/removal',async(req,res)=>res.json(await new MemberRemoval(s.db).preview(req.actor!,id.parse(req.params.workspaceId),id.parse(req.params.userId))));
 app.delete('/api/workspaces/:workspaceId/members/:userId',async(req,res)=>res.json(await new MemberRemoval(s.db).remove(req.actor!,id.parse(req.params.workspaceId),id.parse(req.params.userId))));
 app.post('/api/workspaces/:workspaceId/members/:userId/organization-role',async(req,res)=>res.json(await new Organization(s.db).setOwner(req.actor!,id.parse(req.params.workspaceId),id.parse(req.params.userId),z.object({role:z.enum(['owner','member'])}).strict().parse(req.body).role)));
 app.post('/api/workspaces/:workspaceId/records/:recordId/state',async(req,res)=>{const p=z.object({expectedVersion:z.number().int().min(0),state:z.enum(['in_review','approved','archived']),meaning:z.string().min(1).max(1000)}).parse(req.body);res.json(await s.transition(req.actor!,String(req.params.workspaceId),id.parse(req.params.recordId),p.expectedVersion,p.state,p.meaning));});
 app.get('/api/workspaces/:workspaceId/export',async(req,res)=>{const data=await s.exportWorkspace(req.actor!,String(req.params.workspaceId));if(req.query.format==='html'){res.set('Content-Disposition','attachment; filename="trialagents-inspection.html"');res.type('html').send(inspectionHtml(data));}else{res.set('Content-Disposition','attachment; filename="trialagents-workspace-export.json"');res.json(data);}});
 app.get('/api/workspaces/:workspaceId/automations',async(req,res)=>res.json(await s.automations(req.actor!,String(req.params.workspaceId))));
 app.get('/api/workspaces/:workspaceId/runs',async(req,res)=>res.json(await s.runs(req.actor!,String(req.params.workspaceId))));
 app.post('/api/workspaces/:workspaceId/automations/:automationId/pause',async(req,res)=>res.json(await s.pause(req.actor!,String(req.params.workspaceId),id.parse(req.params.automationId),z.boolean().parse(req.body.paused))));
 app.get('/api/workspaces/:workspaceId/grants',async(req,res)=>res.json(await s.grants(req.actor!,String(req.params.workspaceId))));
 app.post('/api/workspaces/:workspaceId/grants',async(req,res)=>{const g=z.object({action:z.enum(['records.create','documents.import','reports.prepare','reminders.create']),destination:z.string().min(1).max(200),future:z.boolean()}).parse(req.body);res.json(await s.grant(req.actor!,String(req.params.workspaceId),g.action,g.destination,g.future));});
 app.delete('/api/workspaces/:workspaceId/grants/:grantId',async(req,res)=>res.json(await s.revoke(req.actor!,String(req.params.workspaceId),id.parse(req.params.grantId))));
}
export const errors:ErrorRequestHandler=(error,_req,res,_next)=>{
 if(error instanceof ZodError){res.status(400).json({error:'invalid_input',message:error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('; ')});return;}
 if(error instanceof AppError){res.status(error.status).json({error:error.code,message:error.message,...(error.details?{details:error.details}:{})});return;}
 if(error?.code==='23505'){res.status(409).json({error:'conflict',message:'This already exists. Refresh and choose a different name.'});return;}
 if(error?.type==='entity.too.large'){res.status(413).json({error:'too_large',message:'Upload exceeds the configured limit.'});return;}
 console.error(JSON.stringify({event:'request_failed',code:error?.code??'unknown'}));res.status(500).json({error:'unavailable',message:'This action was not confirmed. Refresh its status before retrying.'});
};


