/** Fixed read-only public compiler adapter. Never imports the writable legacy server. */
import { z } from 'zod';
import { assertSafeJson, contentHash, createSnapshot, type Packet } from './rules.ts';
import { resolveOnepageNamedProductSource } from './source-catalog.ts';
import { assertSourceState, createSourceState, normalizedProductType, sourceIssues, sourceResearchContext, type SourceState } from './source-state.ts';
import { activeContentApprovalPolicy, attachResearch } from './source-research.ts';

export const CANONICAL_COMPILER_URL='https://uid-brands-gateway-preview.onrender.com/api/tools/compile_onepage_job';
export const CANONICAL_COMPILE_TIMEOUT_MS=90_000;
export const MAX_CANONICAL_RESPONSE_BYTES=4_000_000;
export const compileInputSchema=z.object({
  brand:z.enum(['pawfecthouse','giftsoul','soulprise']),
  source_url:z.string().max(2000).optional(),
  source_type:z.enum(['auto','product','collection']).optional(),
  product_line:z.string().trim().min(1).max(160).optional(),
  theme:z.string().max(120).optional(),
  research:z.unknown().optional(),
}).strict();
export type CompileInput=z.infer<typeof compileInputSchema>;
const domains={pawfecthouse:'pawfecthouse.com',giftsoul:'giftsoul.co',soulprise:'soulprise.co'};
/** This adapter is for public-source research only; private reference transport is a separate, disabled capability. */
function rejectPrivatePayload(value:unknown,depth=0):void {
  if(depth>64)throw new Error('RESEARCH_DEPTH_LIMIT');
  if(typeof value==='string') {
    if(/^(?:data:|file:)/i.test(value))throw new Error('PRIVATE_OR_BINARY_RESEARCH_UNSUPPORTED');
    if(/^https?:\/\//i.test(value)) {
      let url:URL;try{url=new URL(value);}catch{return;}
      if(url.username||url.password||[...url.searchParams.keys()].some(k=>/^(?:access_token|refresh_token|token|key|api_key|apikey|signature|sig|x-amz-signature|x-goog-signature)$/i.test(k)))throw new Error('CREDENTIAL_IN_RESEARCH_URL');
    }
    return;
  }
  if(Array.isArray(value)){for(const item of value)rejectPrivatePayload(item,depth+1);return;}
  if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)) {
    if(/^(?:authorization|access_token|refresh_token|service_role_key|api_key|apikey|secret|password|data_base64|dataBase64|image_base64|bytes|binary|credentials)$/i.test(key))throw new Error('PRIVATE_OR_BINARY_RESEARCH_UNSUPPORTED');
    if(/^(?:visibility|access|source_access|permission)$/i.test(key)&&typeof item==='string'&&/^(?:private|team|member|members|members_only|authenticated|internal|restricted)$/i.test(item))throw new Error('PRIVATE_REFERENCE_ADAPTER_NOT_CONFIGURED');
    if(/^(?:private|is_private)$/i.test(key)&&item===true)throw new Error('PRIVATE_REFERENCE_ADAPTER_NOT_CONFIGURED');
    rejectPrivatePayload(item,depth+1);
  }
}
export function validateCompileInput(value: unknown): CompileInput {
  const input=compileInputSchema.parse(value);
  if(input.source_url) {
    let url:URL;
    try{url=new URL(input.source_url);}catch{throw new Error('INVALID_SOURCE_URL');}
    if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||
      ![domains[input.brand],'www.'+domains[input.brand]].includes(url.hostname)||
      !/^\/(products|collections)\/[a-zA-Z0-9][a-zA-Z0-9_-]*\/?$/.test(url.pathname))throw new Error('SOURCE_OUTSIDE_BRAND_SCOPE');
    if(input.source_type==='product'&&!url.pathname.startsWith('/products/'))throw new Error('SOURCE_TYPE_URL_MISMATCH');
    if(input.source_type==='collection'&&!url.pathname.startsWith('/collections/'))throw new Error('SOURCE_TYPE_URL_MISMATCH');
  }
  if(input.source_url)rejectPrivatePayload(input.source_url);
  if(input.research!==undefined){assertSafeJson(input.research);if(Buffer.byteLength(JSON.stringify(input.research))>180_000)throw new Error('RESEARCH_INPUT_TOO_LARGE');rejectPrivatePayload(input.research);}
  return input;
}
async function boundedJson(response:Response) {
  const declared=Number(response.headers.get('content-length')||0);
  if(declared>MAX_CANONICAL_RESPONSE_BYTES)throw new Error('CANONICAL_RESPONSE_TOO_LARGE');
  if(!response.body)throw new Error('CANONICAL_RESPONSE_EMPTY');
  const reader=response.body.getReader(),parts:Uint8Array[]=[];
  let size=0;
  try {
    for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>MAX_CANONICAL_RESPONSE_BYTES)throw new Error('CANONICAL_RESPONSE_TOO_LARGE');parts.push(value);}
  } catch(error){await reader.cancel().catch(()=>{});throw error;}
  finally{reader.releaseLock();}
  let packet:unknown;
  try{packet=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw new Error('CANONICAL_RESPONSE_INVALID_JSON');}
  assertSafeJson(packet);
  if(!packet||typeof packet!=='object'||Array.isArray(packet))throw new Error('CANONICAL_RESPONSE_INVALID');
  return packet as Packet;
}
/** Private transport: callers must validate ordinary inputs, and verify any inventory override separately. */
async function readCanonical(input:CompileInput, fetcher:typeof fetch):Promise<Packet> {
  let response:Response;
  try {
    response=await fetcher(CANONICAL_COMPILER_URL,{
      method:'POST',redirect:'error',cache:'no-store',
      headers:{'Content-Type':'application/json','Accept':'application/json','User-Agent':'UID-Brands-Architecture-V2/0.1 read-only-compiler'},
      body:JSON.stringify(input),signal:AbortSignal.timeout(CANONICAL_COMPILE_TIMEOUT_MS),
    });
  } catch {throw new Error('CANONICAL_READ_UNAVAILABLE');}
  if(!response.ok) {await response.body?.cancel().catch(()=>{});throw new Error('CANONICAL_READ_HTTP_'+response.status);}
  const packet=await boundedJson(response);
  if(packet.resolved?.brand!==input.brand||packet.resolved?.branch!=='onepage-system')throw new Error('CANONICAL_ROUTE_MISMATCH');
  if(packet.dynamic_job?.source_url!==(input.source_url||null))throw new Error('CANONICAL_SOURCE_MISMATCH');
  if(!Array.isArray(packet.execution)||!Array.isArray(packet.assets)||!packet.hard_gates)throw new Error('CANONICAL_RESPONSE_INVALID');
  return packet;
}
export async function compileCanonical(rawInput:CompileInput, fetcher:typeof fetch=fetch):Promise<Packet> {
  const input=validateCompileInput(rawInput),packet=await readCanonical(input,fetcher);
  if(input.product_line&&!input.source_url){const scope=packet.named_product_scope;if(!scope||scope.requested_product_type!==input.product_line||scope.match_policy!=='SHOPIFY_PRODUCT_TYPE_EXACT'||scope.requires_store_catalog_scan!==true||scope.no_title_or_handle_contains_fallback!==true||scope.evaluator!=='evaluate_onepage_product_type_scope')throw new Error('CANONICAL_NAMED_SCOPE_MISMATCH');}
  return packet;
}

export type CompileAssessment={
  schemaVersion:'uid.v2.derived-assessment/1';authority:'V2_DERIVED_NOT_CANONICAL';
  canonicalHash:string;sourceHash:string|null;sourceScopeHash:string|null;
  source_issues:string[];contentApprovalPolicy:ReturnType<typeof activeContentApprovalPolicy>;
  research_validation:Record<string,any>;content_plan_assessment:Record<string,any>;
  insight_value_assessment:Record<string,any>;pinterest_validation:Record<string,any>;
  reddit_validation:Record<string,any>;readiness:Record<string,any>;
};
export type CompiledJob={packet:Packet;source:SourceState|null;assessment:CompileAssessment};
export type CompileJobOptions={previousSource?:SourceState|null;fetcher?:typeof fetch;resolveSource?:typeof resolveOnepageNamedProductSource};

/** Unknown upstream source guards block instead of overriding a server-observed pool. */
function canonicalSourceIssues(packet:Packet,source:SourceState|null):string[]{
  const issues:string[]=[],guard=packet.source_execution_guard;
  if(guard!==undefined&&(!guard||typeof guard!=='object'||!['READY','RESOLVED','PASS'].includes(guard.status)))issues.push('CANONICAL_SOURCE_GUARD_BLOCKED');
  if(!source)return issues;
  const scope=packet.named_product_scope;
  // Old compilers expose no server scope, or a declarative contract. New compiler
  // receipts must agree on actual authority and the complete exact-type pool.
  if(scope?.status!==undefined){
    if(scope.status!=='RESOLVED')issues.push('CANONICAL_NAMED_SOURCE_NOT_RESOLVED');
    else {
      const r=source.resolution,identity=(products:any)=>Array.isArray(products)?products.map((p:any)=>({id:p.id,url:p.url,type:typeof p.product_type==='string'?normalizedProductType(p.product_type):null})).sort((a:any,b:any)=>String(a.id).localeCompare(String(b.id))):null;
      if(r.status!=='RESOLVED'||scope.source_url!==r.source_url||scope.brand!==r.brand||scope.catalog_complete!==true||scope.scan_complete!==true||scope.has_more_pages!==false||scope.pixels_inspected!==false||scope.match_policy!=='SHOPIFY_PRODUCT_TYPE_EXACT'||scope.evidence?.authority!==r.evidence.authority||scope.visibility_scope!==r.visibility_scope||scope.whole_store_scan_complete!==r.whole_store_scan_complete||typeof scope.requested_product_type!=='string'||normalizedProductType(scope.requested_product_type)!==normalizedProductType(r.requested_product_type)||contentHash(identity(scope.products))!==contentHash(identity(r.products)))issues.push('CANONICAL_NAMED_SOURCE_MISMATCH');
    }
  }
  return issues;
}

/** Derivations are persisted alongside, never merged into, the immutable canonical packet. */
export function assessForJob(packet:Packet,input:CompileInput,source:SourceState|null):CompileAssessment{
  if(source)assertSourceState(source,input);
  const context={source_url:input.source_url,source_type:input.source_type,research:input.research,theme:input.theme,require_pdp_coverage:true,
    ...(source?.resolution.status==='RESOLVED'?sourceResearchContext(source):{})};
  const derived=attachResearch(packet,context);
  const issues=[...sourceIssues(source,input,input.research),...canonicalSourceIssues(packet,source)];
  const assessment:CompileAssessment={schemaVersion:'uid.v2.derived-assessment/1',authority:'V2_DERIVED_NOT_CANONICAL',canonicalHash:contentHash(packet),sourceHash:source?.hash??null,sourceScopeHash:source?.scopeHash??null,source_issues:[...new Set(issues)],contentApprovalPolicy:activeContentApprovalPolicy(packet),
    research_validation:derived.research_validation,content_plan_assessment:derived.content_plan_assessment!,insight_value_assessment:derived.insight_value_assessment!,pinterest_validation:derived.pinterest_validation,reddit_validation:derived.reddit_validation,
    readiness:{...derived.readiness,...(issues.length?{source_resolution:'BLOCKED',content_authoring:'BLOCKED',asset_generation:'BLOCKED'}:{source_resolution:source?'RESOLVED':'EXPLICIT_OR_UNSPECIFIED_SOURCE'})}};
  assertSafeJson(assessment as unknown);
  return assessment;
}

/** A fresh public read on every call. Only incomplete cursors may resume; complete pools are never evidence caches. */
export async function compileForJob(rawInput:CompileInput,options:CompileJobOptions={}):Promise<CompiledJob>{
  const input=validateCompileInput(rawInput),fetcher=options.fetcher??fetch,resolve=options.resolveSource??resolveOnepageNamedProductSource;
  let source:SourceState|null=null;
  if(input.product_line&&!input.source_url){
    const previous=options.previousSource;
    if(previous)assertSourceState(previous,input);
    const r=previous?.resolution;
    const scan_id=r&&r.status!=='RESOLVED'&&r.scan_id&&r.recovery.action!=='RESTART_CATALOG_SCAN'?r.scan_id:undefined;
    let resolution=await resolve({brand:input.brand,product_line:input.product_line,...(scan_id?{scan_id}:{})},fetcher),restarted=false;
    // Process restart/TTL may lose a bounded in-memory cursor. Restart once from
    // the original brief; never turn persisted partial rows into a complete pool.
    if(scan_id&&resolution.issues.some(code=>['CATALOG_SCAN_UNAVAILABLE','CATALOG_SCAN_EXPIRED'].includes(code))){resolution=await resolve({brand:input.brand,product_line:input.product_line},fetcher);restarted=true;}
    source=createSourceState({brand:input.brand,productLine:input.product_line},resolution,restarted);
  }
  const transportInput=source?{...input,source_url:source.resolution.source_url!,source_type:'collection' as const}:input;
  const packet=await readCanonical(transportInput,fetcher);
  return {packet,source,assessment:assessForJob(packet,input,source)};
}
export async function compileSnapshot(input:CompileInput, baselineCommit:string, fetcher:typeof fetch=fetch) {
  const packet=await compileCanonical(input,fetcher);
  return createSnapshot(packet,{
    sourceUrl:CANONICAL_COMPILER_URL,observedAt:new Date().toISOString(),baselineCommit,
    sourceRevision:packet.creative_quality_contract?.revision??'unavailable',visibility:'public',
    privateReferences:'NOT_REQUESTED_NO_BEARER_FORWARDING',
  });
}
