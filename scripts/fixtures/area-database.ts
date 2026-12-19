// Database: the account-wide table list, one table's rows, schema catalogs, reference options, and the direct reads
// behind the older record screens (types, views, records, aggregate, versions, import check, history).
import type {Area} from './flows.js';

export const database:Area=async(h,sc)=>{
 const {owner,member,outsider,w,w2,tables,records}=sc,W=`/api/workspaces/${w}`;
 await h.op('tables across the account (owner)',owner,'read_account_schema',{offset:0,limit:25});
 await h.op('tables across the account (member, one table hidden)',member,'read_account_schema',{offset:0,limit:25});
 await h.op('tables across the account, second page',owner,'read_account_schema',{offset:2,limit:2});
 await h.op('tables across the account, page too large',owner,'read_account_schema',{offset:0,limit:26});
 await h.op('tables across the account, signed out',null,'read_account_schema',{});

 const page=(typeId:string,more:object={})=>({workspaceId:w,typeId,offset:0,limit:25,query:'',descending:false,...more});
 await h.op('table rows (owner)',owner,'read_database_table',page(tables.studies));
 await h.op('table rows (member)',member,'read_database_table',page(tables.studies));
 await h.op('table rows, search',owner,'read_database_table',page(tables.companies,{query:'Company 0'}));
 await h.op('table rows, sorted descending',owner,'read_database_table',page(tables.companies,{sortField:'funding',descending:true,limit:5}));
 await h.op('table rows, second page',owner,'read_database_table',page(tables.companies,{offset:5,limit:5}));
 await h.op('table rows, within a project',owner,'read_database_table',page(tables.studies,{projectId:sc.projects.oncology}));
 await h.op('table rows, nothing found',owner,'read_database_table',page(tables.contacts,{query:'zzzz'}));
 await h.op('table rows, unknown sort field',owner,'read_database_table',page(tables.companies,{sortField:'missing'}));
 await h.op('table rows, table hidden from the member',member,'read_database_table',page(tables.salaries));
 await h.op('table rows, table hidden from the member (owner sees it)',owner,'read_database_table',page(tables.salaries));
 await h.op('table rows, unknown table',owner,'read_database_table',page(w));
 await h.op('table rows, page too large',owner,'read_database_table',page(tables.companies,{limit:101}));
 await h.op('table rows, no access to the organization',outsider,'read_database_table',page(tables.companies));

 await h.op('schema catalog (owner)',owner,'read_workspace_schema',{workspaceId:w,offset:0,limit:10});
 await h.op('schema catalog (member)',member,'read_workspace_schema',{workspaceId:w,offset:0,limit:10});
 await h.op('schema catalog, one table',owner,'read_workspace_schema',{workspaceId:w,typeId:tables.studies});
 await h.op('schema catalog, second page',owner,'read_workspace_schema',{workspaceId:w,offset:3,limit:2});
 await h.op('schema catalog, hidden table asked by the member',member,'read_workspace_schema',{workspaceId:w,typeId:tables.salaries});
 await h.op('schema catalog, no access to the organization',outsider,'read_workspace_schema',{workspaceId:w});

 const options=(typeId:string,field:string,more:object={})=>({workspaceId:w,typeId,field,query:'',offset:0,...more});
 await h.op('reference options, single relationship',owner,'reference_options',options(tables.contacts,'company'));
 await h.op('reference options, search',owner,'reference_options',options(tables.studies,'sites',{query:'Company 1'}));
 await h.op('reference options, next page',owner,'reference_options',options(tables.studies,'sponsor',{offset:10}));
 await h.op('reference options, person field',owner,'reference_options',options(tables.studies,'lead'));
 await h.op('reference options, document field',owner,'reference_options',options(tables.studies,'protocol'));
 await h.op('reference options (member)',member,'reference_options',options(tables.contacts,'company'));
 await h.op('reference options, not a reference field',owner,'reference_options',options(tables.studies,'title'));
 await h.op('reference options, unknown field',owner,'reference_options',options(tables.studies,'missing'));
 await h.rest('reference options, direct',owner,'GET /api/workspaces/:w/types/:typeId/references/:field',`${W}/types/${tables.contacts}/references/company?q=Synthetic&offset=0`);

 // Direct reads of the older screens (widget names: list_tables, list_views, read_records, summarize_records, record_versions).
 await h.rest('tables and fields (owner)',owner,'GET /api/workspaces/:w/types',`${W}/types`);
 await h.rest('tables and fields (member)',member,'GET /api/workspaces/:w/types',`${W}/types`);
 await h.rest('tables and fields, no access to the organization',outsider,'GET /api/workspaces/:w/types',`${W}/types`);
 await h.rest('tables and fields, other organization',outsider,'GET /api/workspaces/:w/types',`/api/workspaces/${w2}/types`);
 await h.rest('saved views (owner)',owner,'GET /api/workspaces/:w/views',`${W}/views`);
 await h.rest('saved views (member)',member,'GET /api/workspaces/:w/views',`${W}/views`);
 await h.rest('saved views, none',outsider,'GET /api/workspaces/:w/views',`/api/workspaces/${w2}/views`);
 const R='GET /api/workspaces/:w/types/:typeId/records',list=`${W}/types/${tables.studies}/records`;
 await h.rest('records, first page (owner)',owner,R,list);
 await h.rest('records, first page (member)',member,R,list);
 await h.rest('records, archived only',owner,R,`${list}?state=archived`);
 await h.rest('records, all states with search and paging',owner,R,`${list}?state=all&q=SYN-10&limit=3&offset=1`);
 await h.rest('records, through a saved view',owner,R,`${list}?viewId=${sc.view}`);
 await h.rest('records, by month of a date field',owner,R,`${list}?dateField=start_date&month=2027-03`);
 await h.rest('records, due before a date',owner,R,`${list}?dateField=start_date&dueBefore=2027-04-01`);
 await h.rest('records, invalid query',owner,R,`${list}?limit=500&month=March`);
 await h.rest('records, table hidden from the member',member,R,`${W}/types/${tables.salaries}/records`);
 await h.rest('records, unknown table',owner,R,`${W}/types/${w}/records`);
 const A='GET /api/workspaces/:w/types/:typeId/aggregate',sum=`${W}/types/${tables.studies}/aggregate`;
 await h.rest('aggregate, counts by a select field',owner,A,`${sum}?groupBy=status`);
 await h.rest('aggregate, sum of a money field by group',owner,A,`${sum}?groupBy=phase&metric=budget`);
 await h.rest('aggregate, totals only',owner,A,sum);
 await h.rest('aggregate (member)',member,A,`${sum}?groupBy=status`);
 await h.rest('aggregate, unknown group field',owner,A,`${sum}?groupBy=missing`);
 const V='GET /api/workspaces/:w/records/:id/versions';
 await h.rest('record versions, edited record',owner,V,`${W}/records/${records.companies[0]}/versions`);
 await h.rest('record versions, with offset',owner,V,`${W}/records/${records.companies[0]}/versions?offset=1`);
 await h.rest('record versions (member)',member,V,`${W}/records/${records.studies[0]}/versions`);
 await h.rest('record versions, record hidden from the member',member,V,`${W}/records/${records.salaries[0]}/versions`);
 await h.rest('record versions, unknown record',owner,V,`${W}/records/${w}/versions`);

 // Legacy record form: submit / approve / archive one record.
 const S='POST /api/workspaces/:w/records/:id/state',state=`${W}/records/${records.contacts[8]}/state`;
 await h.rest('record state, send for review',owner,S,state,{expectedVersion:0,state:'in_review',meaning:'Synthetic review request'});
 await h.rest('record state, stale version',owner,S,state,{expectedVersion:0,state:'approved',meaning:'Synthetic approval'});
 await h.rest('record state, approve',owner,S,state,{expectedVersion:1,state:'approved',meaning:'Synthetic approval'});
 await h.rest('record state, invalid state',owner,S,state,{expectedVersion:2,state:'draft',meaning:'x'});
 await h.rest('record state (member)',member,S,`${W}/records/${records.contacts[7]}/state`,{expectedVersion:0,state:'in_review',meaning:'Synthetic review request'});

 // Bulk import check (widget name: check_import).
 const I='POST /api/workspaces/:w/import-check',headers=['Name','Stage','Funding','Founded','Active'];
 await h.rest('import check, clean rows',owner,I,`${W}/import-check`,{typeId:tables.companies,headers,rows:[['Imported Company A','Seed','100000','2020-01-31','true'],['Imported Company B','Public','2500000','2018-06-01','false']]});
 await h.rest('import check, rows with problems',owner,I,`${W}/import-check`,{typeId:tables.companies,headers:[...headers,'Unknown column'],rows:[['','Series Z','a lot','31/01/2020','maybe','x'],['Synthetic Company 01','Seed','1','2020-01-01','true','y']]});
 await h.rest('import check (member)',member,I,`${W}/import-check`,{typeId:tables.companies,headers,rows:[['Imported Company C','Seed','1','2020-01-31','true']]});
 await h.rest('import check, invalid body',owner,I,`${W}/import-check`,{typeId:tables.companies});
 await h.rest('import check, table hidden from the member',member,I,`${W}/import-check`,{typeId:tables.salaries,headers:['Employee'],rows:[['Employee 9']]});

 // Old audit list (legacy "activity" tab).
 const H='GET /api/workspaces/:w/history';
 await h.rest('history, first page',owner,H,`${W}/history`);
 await h.rest('history, filtered by action',owner,H,`${W}/history?offset=0&action=record.created`);
 await h.rest('history (member)',member,H,`${W}/history`);
 await h.rest('history, no access to the organization',outsider,H,`${W}/history`);

 // Older Projects panel.
 await h.op('record facts',owner,'list_record_facts',{workspaceId:w,recordId:records.companies[0],offset:0});
 await h.op('record facts, unknown record',owner,'list_record_facts',{workspaceId:w,recordId:w,offset:0});
 await h.op('cross-table links',owner,'list_cross_table_links',{workspaceId:w,recordId:records.companies[0],offset:0});
 await h.op('table mappings (none)',owner,'list_table_mappings',{workspaceId:w,offset:0});
 await h.op('table mappings (member)',member,'list_table_mappings',{workspaceId:w,offset:0});
};
