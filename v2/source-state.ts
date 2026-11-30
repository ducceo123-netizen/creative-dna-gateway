/** Server-owned public inventory receipts. Never construct this state from host research proof. */
import { isDeepStrictEqual } from 'node:util';
import { assertSafeJson, contentHash } from './rules.ts';
import { onepageNamedSourceUrls, type NamedProductSourceResolution } from './source-catalog.ts';
import { namedProductScopeIssues, type ResearchContext, type NamedOnepageProductScope } from './source-research.ts';

export const MAX_SOURCE_STATE_BYTES=1024*1024;
export type SourceRequest={brand:string;productLine:string};
export type SourceState={schemaVersion:'uid.v2.verified-source/1';request:SourceRequest;resolution:NamedProductSourceResolution;hash:string;scopeHash:string;restartedAfterCursorLoss:boolean};
export const normalizedProductType=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('en-US');
const hosts:Record<string,string>={pawfecthouse:'pawfecthouse.com',giftsoul:'giftsoul.co',soulprise:'soulprise.co'};
const fail=(detail:string):never=>{throw new Error('INVALID_VERIFIED_SOURCE:'+detail);};
const digest=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function validateResolution(resolution:NamedProductSourceResolution,request:SourceRequest){
  const r=resolution,host=Object.hasOwn(hosts,request.brand)?hosts[request.brand]:undefined;
  if(!host||typeof request.productLine!=='string'||!request.productLine.trim()||request.productLine.length>160)fail('REQUEST');
  if(!r||typeof r!=='object'||r.brand!==request.brand||typeof r.requested_product_type!=='string'||normalizedProductType(r.requested_product_type)!==normalizedProductType(request.productLine))fail('REQUEST_BINDING');
  if(!['RESOLVED','BLOCKED','IN_PROGRESS'].includes(r.status)||r.source_type!=='collection'||!onepageNamedSourceUrls(request.brand).includes(r.source_url||'')||r.match_policy!=='SHOPIFY_PRODUCT_TYPE_EXACT'||r.title_contains_fallback!==false||r.pdp_review_required!==true||r.pixels_inspected!==false)fail('AUTHORITY');
  const graphql=r.source_url!.endsWith('/api/2026-10/graphql.json');
  if(!r.evidence||r.evidence.catalog_url!==r.source_url||r.evidence.authority!==(graphql?'TOKENLESS_STOREFRONT_EXACT_TYPE_QUERY':'PUBLIC_SHOPIFY_JSON_CATALOG')||r.visibility_scope!==(graphql?'PUBLIC_TOKENLESS_STOREFRONT_QUERY':'PUBLIC_SHOPIFY_JSON_CATALOG')||typeof r.publication_note!=='string'||!r.publication_note.trim()||r.publication_note.length>2000||r.evidence.transactional_snapshot!==false)fail('PROVENANCE');
  if(r.evidence.pagination!==(graphql?'STOREFRONT_CURSOR_UNTIL_HAS_NEXT_FALSE':'SEQUENTIAL_PAGE_NUMBERS_UNTIL_EMPTY')||(graphql&&(r.evidence.api_version!=='2026-10'||r.whole_store_scan_complete!==false)))fail('PAGINATION_AUTHORITY');
  if(typeof r.catalog_complete!=='boolean'||r.scan_complete!==r.catalog_complete||r.has_more_pages===r.catalog_complete||typeof r.has_more_pages!=='boolean'||r.source_verified_by_server!==(r.status==='RESOLVED'))fail('COMPLETENESS');
  if(!Array.isArray(r.issues)||r.issues.some(s=>typeof s!=='string'||s.length>300))fail('ISSUES');
  if(r.status==='RESOLVED'&&(!r.catalog_complete||r.has_more_pages||r.issues.length))fail('RESOLVED_WITHOUT_COMPLETENESS');
  if(r.status==='IN_PROGRESS'&&(graphql||r.catalog_complete||!digest(r.scan_id)))fail('INVALID_CONTINUATION');
  if(r.scan_id!==null&&(!digest(r.scan_id)||!Number.isFinite(Date.parse(r.scan_expires_at||''))))fail('CURSOR');
  if(!Array.isArray(r.products)||r.products.length>2000||r.matched_count!==r.products.length||!Array.isArray(r.product_ids)||!isDeepStrictEqual(r.product_ids,r.products.map(p=>p.id))||!Array.isArray(r.issues)||r.issues.some(s=>typeof s!=='string'||s.length>300))fail('PRODUCT_POOL');
  if(r.status==='RESOLVED'&&!r.products.length)fail('EMPTY_RESOLVED_POOL');
  const ids=new Set<string>(),urls=new Set<string>();
  for(const p of r.products){
    if(!p||typeof p.id!=='string'||!/^[1-9]\d{0,29}$/.test(p.id))fail('PRODUCT_ID');
    if(typeof p.title!=='string'||!p.title.trim()||p.title.length>2000||typeof p.product_type!=='string'||normalizedProductType(p.product_type)!==normalizedProductType(request.productLine))fail('PRODUCT_TYPE');
    if(typeof p.url!=='string'||!new RegExp('^https://'+host!.replaceAll('.','\\.')+'/products/[a-zA-Z0-9][a-zA-Z0-9-]*$').test(p.url)||ids.has(p.id)||urls.has(p.url))fail('PRODUCT_URL');
    ids.add(p.id);urls.add(p.url);
  }
  if(!Number.isFinite(Date.parse(r.evidence.observed_at))||Date.parse(r.evidence.observed_at)>Date.now()+60000||!Array.isArray(r.evidence.pages)||r.evidence.pages.length>101||r.evidence.page_count!==r.evidence.pages.length)fail('EVIDENCE');
  if(r.evidence.pages.some((p,i)=>p.page!==i+1||!Number.isInteger(p.count)||p.count<0||p.count>(graphql?100:250)||!Number.isInteger(p.bytes)||p.bytes<0||!digest(p.sha256)))fail('PAGE_RECEIPT');
  if(r.status==='RESOLVED'&&(!r.evidence.pages.length||(!graphql&&r.evidence.pages.at(-1)!.count!==0)))fail('TERMINAL_PAGE');
}
const sourceScope=(request:SourceRequest,r:NamedProductSourceResolution)=>({request:{brand:request.brand,productLine:normalizedProductType(request.productLine)},sourceUrl:r.source_url,authority:r.evidence.authority,visibility:r.visibility_scope,complete:r.status==='RESOLVED'&&r.catalog_complete,products:[...r.products].sort((a,b)=>a.id.localeCompare(b.id))});
export function createSourceState(request:SourceRequest,resolution:NamedProductSourceResolution,restartedAfterCursorLoss=false):SourceState{
  assertSafeJson(resolution as unknown);validateResolution(resolution,request);
  const base={schemaVersion:'uid.v2.verified-source/1' as const,request:structuredClone(request),resolution:structuredClone(resolution),scopeHash:contentHash(sourceScope(request,resolution)),restartedAfterCursorLoss};
  const state={...base,hash:contentHash(base)};
  if(Buffer.byteLength(JSON.stringify(state))>MAX_SOURCE_STATE_BYTES)throw new Error('SOURCE_STATE_TOO_LARGE');
  return state;
}
export function assertSourceState(state:SourceState,input?:{brand:string;productLine?:string;product_line?:string;sourceUrl?:string;source_url?:string}):void{
  assertSafeJson(state as unknown);
  if(!state||state.schemaVersion!=='uid.v2.verified-source/1'||Buffer.byteLength(JSON.stringify(state))>MAX_SOURCE_STATE_BYTES)fail('STATE');
  const {hash,...base}=state;
  if(!digest(hash)||contentHash(base)!==hash)fail('HASH');
  validateResolution(state.resolution,state.request);
  if(state.scopeHash!==contentHash(sourceScope(state.request,state.resolution)))fail('SCOPE_HASH');
  if(input&&(input.sourceUrl||input.source_url||input.brand!==state.request.brand||normalizedProductType(input.productLine??input.product_line??'')!==normalizedProductType(state.request.productLine)))fail('JOB_BINDING');
}
export function sourceResearchContext(state:SourceState):ResearchContext{
  assertSourceState(state);
  if(state.resolution.status!=='RESOLVED')throw new Error('NAMED_SOURCE_NOT_RESOLVED');
  return {resolved_brand:state.request.brand,source_url:state.resolution.source_url!,source_type:'collection',require_pdp_coverage:true,named_product_scope:structuredClone(state.resolution) as NamedOnepageProductScope};
}
/** Missing/unknown source state blocks. Research is separately checked against the complete verified pool. */
export function sourceIssues(state:SourceState|null|undefined,input:{brand:string;productLine?:string;product_line?:string;sourceUrl?:string;source_url?:string},research?:unknown):string[]{
  if(input.sourceUrl||input.source_url||!(input.productLine||input.product_line))return [];
  if(!state)return ['VERIFIED_NAMED_SOURCE_REQUIRED'];
  try{assertSourceState(state,input);}catch{return ['INVALID_VERIFIED_NAMED_SOURCE'];}
  const r=state.resolution;
  if(r.status!=='RESOLVED')return [r.status==='IN_PROGRESS'?'NAMED_SOURCE_IN_PROGRESS':'NAMED_SOURCE_BLOCKED',...r.issues];
  if(research!==undefined){const scope=research&&typeof research==='object'&&!Array.isArray(research)?(research as Record<string,any>).scope:undefined;return namedProductScopeIssues(sourceResearchContext(state),scope);}
  return [];
}
