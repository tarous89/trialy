// Documents: the list, uploading an original (a prepared change, then commit), reading extracted text, downloading
// the original, controlled-document review and acknowledgement, and full-text search.
// No extraction worker runs in the recorder: the queued extraction jobs are run in-process (the worker's own runOne)
// at two points, so that both the pending and the ready states of a version are recorded.
import {runOne} from '../../src/worker/processor.js';
import {dataChange,type Area} from './flows.js';

export const documents:Area=async(h,sc)=>{
 const {owner,member,colleague,outsider,w,w2}=sc,W=`/api/workspaces/${w}`,version=sc.document.id as string;
 const base64=(text:string)=>Buffer.from(text,'utf8').toString('base64');
 const extractAll=async()=>{for(let i=0;i<20&&await runOne(h.setup);i++);};
 await h.rest('documents, text extraction still pending',owner,'GET /api/workspaces/:w/documents',`${W}/documents`);
 await h.rest('document text, extraction still pending',owner,'GET /api/workspaces/:w/documents/:versionId/text',`${W}/documents/${version}/text`);
 await h.rest('search documents, extraction still pending',owner,'GET /api/workspaces/:w/search',`${W}/search?q=endpoint`);
 await extractAll();
 await h.rest('documents',owner,'GET /api/workspaces/:w/documents',`${W}/documents`);
 await h.rest('documents (member with limited access)',member,'GET /api/workspaces/:w/documents',`${W}/documents`);
 await h.rest('documents (colleague, a full member)',colleague,'GET /api/workspaces/:w/documents',`${W}/documents`);
 await h.rest('documents, no access to the organization',outsider,'GET /api/workspaces/:w/documents',`${W}/documents`);
 await h.rest('documents, organization without documents',outsider,'GET /api/workspaces/:w/documents',`/api/workspaces/${w2}/documents`);
 await h.rest('documents, signed out',null,'GET /api/workspaces/:w/documents',`${W}/documents`);

 // Upload: the preview is a prepared data change; committing it stores the version.
 const file={workspaceId:w,filename:'synthetic-monitoring-plan.txt',mime:'text/plain',base64:base64('Synthetic monitoring plan.\nVisits every eight weeks.\nNo real study is described here.\n'),ai:true};
 const upload=await h.op('upload a new document: preview',owner,'preview_document_upload',file);
 await h.op('upload a new document: commit',owner,'commit_change',{previewId:upload.body.id,digest:upload.body.digest,confirmed:true});
 const listed=(await h.rest('documents after an upload',owner,'GET /api/workspaces/:w/documents',`${W}/documents`)).body as any[];
 const first=listed.find(d=>d.id===version)??listed[0],added=listed.find(d=>d.filename===file.filename)??listed[0];
 const next=await h.op('upload as a new version of a document (the old server stores a separate document): preview',owner,'preview_document_upload',{...file,filename:'synthetic-protocol-v2.txt',base64:base64('Synthetic protocol SYN-001, version 2.\nPrimary endpoint: change from baseline at week 16.\n'),documentId:first.document_id,expectedVersion:first.version});
 if(next.status<300)await h.op('upload as a new version of a document (the old server stores a separate document): commit',owner,'commit_change',{previewId:next.body.id,digest:next.body.digest,confirmed:true});
 const stale=await h.op('upload as a new version, stale version number (not checked): preview',owner,'preview_document_upload',{...file,documentId:first.document_id,expectedVersion:first.version});
 await h.op('upload as a new version, stale version number (not checked): commit',owner,'commit_change',{previewId:stale.body.id,digest:stale.body.digest,confirmed:true});
 const unknown=await h.op('upload as a new version, unknown document (not checked): preview',owner,'preview_document_upload',{...file,documentId:w,expectedVersion:1});
 await h.op('upload as a new version, unknown document (not checked): commit',owner,'commit_change',{previewId:unknown.body.id,digest:unknown.body.digest,confirmed:true});
 const hidden=await h.op('upload a document the assistants may not read: preview',owner,'preview_document_upload',{...file,filename:'synthetic-private-note.txt',ai:false});
 await h.op('upload: discard the preview',owner,'discard_preview',{previewId:hidden.body.id});
 await h.op('upload, empty file',owner,'preview_document_upload',{...file,filename:'empty.txt',base64:''});
 await h.op('upload, content that is not base64',owner,'preview_document_upload',{...file,base64:'not base64!'});
 await h.op('upload, file type that is not accepted',owner,'preview_document_upload',{...file,filename:'tool.exe',mime:'application/x-msdownload'});
 await h.op('upload (member with limited access)',member,'preview_document_upload',{...file,filename:'member-note.txt'});
 await h.op('upload, no access to the organization',outsider,'preview_document_upload',file);

 // Text and original.
 const text='GET /api/workspaces/:w/documents/:versionId/text',download='GET /api/workspaces/:w/documents/:versionId/download';
 await h.rest('document text',owner,text,`${W}/documents/${version}/text`);
 await h.rest('document text, from an offset',owner,text,`${W}/documents/${version}/text?offset=20`);
 await h.rest('document text, offset past the end',owner,text,`${W}/documents/${version}/text?offset=100000`);
 await extractAll();
 await h.rest('document text, version just uploaded',owner,text,`${W}/documents/${added.id}/text`);
 await h.rest('document text (member with limited access)',member,text,`${W}/documents/${version}/text`);
 await h.rest('document text, unknown version',owner,text,`${W}/documents/${w}/text`);
 await h.rest('document text, invalid offset',owner,text,`${W}/documents/${version}/text?offset=-1`);
 await h.rest('download the original',owner,download,`${W}/documents/${version}/download`);
 await h.rest('download the original (member with limited access)',member,download,`${W}/documents/${version}/download`);
 await h.rest('download, unknown version',owner,download,`${W}/documents/${w}/download`);
 await h.rest('download, no access to the organization',outsider,download,`${W}/documents/${version}/download`);

 // Controlled documents: a reviewer is set by a prepared change (document_controls), then review and acknowledgement.
 const review='POST /api/workspaces/:w/documents/:versionId/review',acknowledge='POST /api/workspaces/:w/documents/:versionId/acknowledge';
 await h.rest('review a document that has no reviewer',owner,review,`${W}/documents/${added.id}/review`,{expectedVersion:-1,state:'in_review',meaning:'Sent for review',confirmed:true});
 const current=async(documentId:string)=>((await h.send(owner,'GET',`${W}/documents`)).body as any[]).find(d=>d.document_id===documentId);
 await dataChange(h,'set a reviewer, folder and expiry (document controls)',owner,w,{kind:'document_controls',documentId:added.document_id,expectedVersion:(await current(added.document_id))?.control_version??-1,linkedRecordId:null,reviewerId:colleague.actor.userId,expiresOn:'2028-06-30',folder:'Plans'});
 const controlled=await current(added.document_id),cv=controlled?.control_version??controlled?.controlVersion??0;
 await h.rest('documents with a controlled document',owner,'GET /api/workspaces/:w/documents',`${W}/documents`);
 await h.rest('send for review',owner,review,`${W}/documents/${added.id}/review`,{expectedVersion:cv,state:'in_review',meaning:'Sent for review',confirmed:true});
 const inReview=await current(added.document_id),rv=inReview?.control_version??inReview?.controlVersion??cv+1;
 await h.rest('approve, by someone who is not the reviewer',member,review,`${W}/documents/${added.id}/review`,{expectedVersion:rv,state:'approved',meaning:'Approved',confirmed:true});
 await h.rest('approve, stale version',colleague,review,`${W}/documents/${added.id}/review`,{expectedVersion:rv+7,state:'approved',meaning:'Approved',confirmed:true});
 await h.rest('acknowledge before approval',owner,acknowledge,`${W}/documents/${added.id}/acknowledge`,{meaning:'Read and understood',confirmed:true});
 await h.rest('approve (the reviewer)',colleague,review,`${W}/documents/${added.id}/review`,{expectedVersion:rv,state:'approved',meaning:'Reviewed and approved for use',confirmed:true});
 await h.rest('review, without a meaning',colleague,review,`${W}/documents/${added.id}/review`,{expectedVersion:rv+1,state:'approved',meaning:'',confirmed:true});
 await h.rest('acknowledge an approved document',owner,acknowledge,`${W}/documents/${added.id}/acknowledge`,{meaning:'Read and understood',confirmed:true});
 await h.rest('acknowledge twice',owner,acknowledge,`${W}/documents/${added.id}/acknowledge`,{meaning:'Read and understood',confirmed:true});
 await h.rest('acknowledge (colleague)',colleague,acknowledge,`${W}/documents/${added.id}/acknowledge`,{meaning:'Read and understood',confirmed:true});
 await h.rest('acknowledge, without confirmation',owner,acknowledge,`${W}/documents/${added.id}/acknowledge`,{meaning:'Read and understood'});
 await h.rest('acknowledge, unknown version',owner,acknowledge,`${W}/documents/${w}/acknowledge`,{meaning:'Read and understood',confirmed:true});
 await h.rest('documents after review and acknowledgement',owner,'GET /api/workspaces/:w/documents',`${W}/documents`);

 // Search.
 const search='GET /api/workspaces/:w/search';
 await h.rest('search documents',owner,search,`${W}/search?q=endpoint`);
 await h.rest('search documents, two words',owner,search,`${W}/search?q=${encodeURIComponent('synthetic protocol')}`);
 await h.rest('search documents, nothing found',owner,search,`${W}/search?q=zzzz`);
 await h.rest('search documents (member with limited access)',member,search,`${W}/search?q=endpoint`);
 await h.rest('search documents, empty query',owner,search,`${W}/search?q=`);
 await h.rest('search documents, no access to the organization',outsider,search,`${W}/search?q=endpoint`);
};
