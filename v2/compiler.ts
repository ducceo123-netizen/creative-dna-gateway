/** Fixed read-only public compiler adapter. Never imports the writable legacy server. */
import { z } from 'zod';
import { assertSafeJson, contentHash, createSnapshot, type Packet } from './rules.ts';
import { resolveOnepageNamedProductSource } from './source-catalog.ts';
import { assertSourceState, createSourceState, normalizedProductType, sourceIssues, sourceResearchContext, type SourceState } from './source-state.ts';
import { activeContentApprovalPolicy, attachResearch } from './source-research.ts';

export const CANONICAL_COMPILER_URL='https://uid-brands-gateway-preview.onrender.com/api/tools/compile_onepage_job';
export const CANONICAL_COMPILE_TIMEOUT_MS=90_000;
export const MAX_CANONICAL_RESPONSE_BYTES=4_000_000;
const MAX_CANONICAL_READ_ATTEMPTS=2,MAX_AUTOMATIC_RETRY_DELAY_MS=60_000,DEFAULT_RETRY_DELAY_MS=250;
const TRANSIENT_HTTP_STATUSES=new Set([429,502,503,504]);
/** Safe dependency failure metadata only: upstream bodies, URLs and credentials are never exposed. */
export class CanonicalReadError extends Error {
  readonly recovery:{action:'RETRY_CANONICAL_READ'|'RESOLVE_CANONICAL_READ_BLOCKER';canonicalRulesRequired:true;mayBypassCanonical:false;instruction:string};
  constructor(readonly code:string,readonly status:number,readonly upstreamStatus:number|null,readonly retryable:boolean,readonly retryAfterMs:number|null,readonly attempts:number){
    super(code);
    this.recovery={action:retryable?'RETRY_CANONICAL_READ':'RESOLVE_CANONICAL_READ_BLOCKER',canonicalRulesRequired:true,mayBypassCanonical:false,
      instruction:(retryable?'Respect retryAfterMs when provided.':'Resolve the canonical read blocker first.')+' Preserve the original job, inputs, expected revision and idempotency key. Reload any existing job state and reconcile its revision before deciding whether a mutation retry is still needed. Do not automatically replay the enclosing V2 operation: canonical read failure does not prove that operation was unexecuted. Canonical standards remain required; do not infer missing rules, skip gates, claim completion, or create an independent HTML fallback.'};
  }
}
/** Unknown or excessive Retry-After values suppress automatic retry rather than shortening the server delay. */
function retryAfter(header:string|null,now:number):{present:boolean;delay:number|null}{
  if(header===null)return {present:false,delay:null};
  const value=header.trim();let delay:number=NaN;
  if(value.length<=128){
    if(/^\d+$/.test(value))delay=Number(value)*1000;
    else if(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)){
      const date=Date.parse(value);if(Number.isFinite(date)&&new Date(date).toUTCString()===value)delay=Math.max(0,date-now);
    }
  }
  return {present:true,delay:Number.isSafeInteger(delay)&&delay>=0?delay:null};
}
function cancelBody(response:Response):void{void response.body?.cancel().catch(()=>{});}
function retryDelay(ms:number,signal:AbortSignal):Promise<void>{
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason);return;}
    const done=()=>{signal.removeEventListener('abort',abort);resolve();};
    const timer=setTimeout(done,ms),abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
  });
}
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
async function boundedJson(response:Response,signal:AbortSignal) {
  const declared=Number(response.headers.get('content-length')||0);
  if(declared>MAX_CANONICAL_RESPONSE_BYTES){cancelBody(response);throw new Error('CANONICAL_RESPONSE_TOO_LARGE');}
  if(!response.body)throw new Error('CANONICAL_RESPONSE_EMPTY');
  const reader=response.body.getReader(),parts:Uint8Array[]=[];
  const abort=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',abort,{once:true});
  let size=0;
  try {
    for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>MAX_CANONICAL_RESPONSE_BYTES)throw new Error('CANONICAL_RESPONSE_TOO_LARGE');parts.push(value);}
  } catch(error){void reader.cancel().catch(()=>{});throw error;}
  finally{signal.removeEventListener('abort',abort);reader.releaseLock();}
  let packet:unknown;
  try{packet=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw new Error('CANONICAL_RESPONSE_INVALID_JSON');}
  try{assertSafeJson(packet);}catch{throw new Error('CANONICAL_RESPONSE_INVALID');}
  if(!packet||typeof packet!=='object'||Array.isArray(packet))throw new Error('CANONICAL_RESPONSE_INVALID');
  return packet as Packet;
}
/** Private transport: callers must validate ordinary inputs, and verify any inventory override separately. */
async function readCanonical(input:CompileInput, fetcher:typeof fetch):Promise<Packet> {
  // Serialize once: retries cannot observe caller mutation, and only this fixed read-only operation repeats.
  const body=JSON.stringify(input),brand=input.brand,sourceUrl=input.source_url||null;
  const controller=new AbortController(),deadline=Date.now()+CANONICAL_COMPILE_TIMEOUT_MS;
  let attempts=0;
  const timeoutError=()=>new CanonicalReadError('CANONICAL_READ_TIMEOUT',504,null,true,null,attempts);
  let timer:ReturnType<typeof setTimeout>;
  const expired=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{const error=timeoutError();controller.abort(error);reject(error);},CANONICAL_COMPILE_TIMEOUT_MS);});
  const read=async():Promise<Packet>=>{
    for(;;){
      if(controller.signal.aborted||Date.now()>=deadline)throw timeoutError();
      attempts++;
      let failure:CanonicalReadError,headerPresent=false;
      try{
        const response=await fetcher(CANONICAL_COMPILER_URL,{
          method:'POST',redirect:'error',cache:'no-store',
          headers:{'Content-Type':'application/json','Accept':'application/json','User-Agent':'UID-Brands-Architecture-V2/0.1 read-only-compiler'},
          body,signal:controller.signal,
        });
        if(controller.signal.aborted){cancelBody(response);throw timeoutError();}
        if(!response.ok){
          const after=retryAfter(response.headers.get('retry-after'),Date.now());headerPresent=after.present;cancelBody(response);
          throw new CanonicalReadError('CANONICAL_READ_HTTP_'+response.status,response.status===429?429:response.status===504?504:TRANSIENT_HTTP_STATUSES.has(response.status)?503:502,response.status,TRANSIENT_HTTP_STATUSES.has(response.status),after.delay,attempts);
        }
        let packet:Packet;
        try{packet=await boundedJson(response,controller.signal);}
        catch(error){
          if(controller.signal.aborted)throw timeoutError();
          const code=error instanceof Error&&/^CANONICAL_RESPONSE_(?:TOO_LARGE|EMPTY|INVALID_JSON|INVALID)$/.test(error.message)?error.message:null;
          if(code)throw new CanonicalReadError(code,502,response.status,false,null,attempts);
          throw error;
        }
        if(controller.signal.aborted||Date.now()>=deadline)throw timeoutError();
        if(packet.resolved?.brand!==brand||packet.resolved?.branch!=='onepage-system')throw new CanonicalReadError('CANONICAL_ROUTE_MISMATCH',502,response.status,false,null,attempts);
        if(packet.dynamic_job?.source_url!==sourceUrl)throw new CanonicalReadError('CANONICAL_SOURCE_MISMATCH',502,response.status,false,null,attempts);
        if(!Array.isArray(packet.execution)||!Array.isArray(packet.assets)||!packet.hard_gates)throw new CanonicalReadError('CANONICAL_RESPONSE_INVALID',502,response.status,false,null,attempts);
        return packet;
      }catch(error){
        if(controller.signal.aborted)throw timeoutError();
        failure=error instanceof CanonicalReadError?error:new CanonicalReadError('CANONICAL_READ_UNAVAILABLE',503,null,true,null,attempts);
      }
      const delay=failure.retryAfterMs??DEFAULT_RETRY_DELAY_MS;
      if(!failure.retryable||attempts>=MAX_CANONICAL_READ_ATTEMPTS||(headerPresent&&failure.retryAfterMs===null)||delay>MAX_AUTOMATIC_RETRY_DELAY_MS||Date.now()+delay>=deadline)throw failure;
      await retryDelay(delay,controller.signal);
    }
  };
  // The race includes streamed bodies and fetch implementations that ignore AbortSignal.
  try{return await Promise.race([read(),expired]);}finally{clearTimeout(timer!);}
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
