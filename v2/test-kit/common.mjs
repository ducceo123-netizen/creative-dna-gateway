import {readFileSync,statSync,openSync,writeFileSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
export const ALLOWED_ORIGIN='https://uid-brands-architecture-v2-test.onrender.com';
export const BASELINE_COMMIT='87bf39d1f38eb1d0baee159b921efbd7e3aaf923';
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export const smokeIdempotencyKey=(mode,sourceCommit)=>'test-kit-smoke-v2-'+mode+(mode==='public'?'-'+randomUUID():'')+(sourceCommit?'-'+sourceCommit.slice(0,12):'');
export function argumentsFor(names){
 const values={};const args=process.argv.slice(2);
 if(args.length===1&&['--help','-h'].includes(args[0])){const mode=names.includes('before')?'resume':'smoke';console.log(`Node.js 24.14+, no npm dependencies.\nUsage: node ${mode}.mjs --origin ${ALLOWED_ORIGIN} --output /new/report.json${mode==='resume'?' --before /prior/smoke.json --deployment dep-ID':''} [--source-commit COMMIT_SHA]\nDefault: --auth-mode public, no token. Public sandbox jobs and assets are shared.\nOptional private identity: --auth-mode bearer --token-file /private/token.txt\nBearer token files must be private (chmod 600); output must not already exist.\n${mode==='smoke'?'Creates/resumes one isolated test job and uploads a labelled synthetic PNG.':'Reads an existing job and bytes; does not restart, deploy or upload.'}\nNo production endpoint is contacted.`);process.exit(0);}
 for(let i=0;i<args.length;i+=2){const flag=args[i];if(!flag?.startsWith('--')||!names.includes(flag.slice(2))||!args[i+1]||args[i+1].startsWith('--')||Object.hasOwn(values,flag.slice(2)))throw Error('INVALID_ARGUMENTS');values[flag.slice(2)]=args[i+1];}
 for(const key of ['origin','output'])if(!values[key])throw Error('REQUIRED_ARGUMENT_MISSING');
 values['auth-mode']??='public';
 if(!['public','bearer'].includes(values['auth-mode']))throw Error('INVALID_AUTH_MODE');
 if(values['auth-mode']==='bearer'&&!values['token-file'])throw Error('REQUIRED_BEARER_TOKEN_FILE');
 if(values['auth-mode']==='public'&&values['token-file'])throw Error('INVALID_PUBLIC_MODE_TOKEN_FILE');
 if(values.origin!==ALLOWED_ORIGIN)throw Error('ISOLATED_ORIGIN_REQUIRED');
 if(values['source-commit']&&!/^[a-f0-9]{7,40}$/.test(values['source-commit']))throw Error('INVALID_SOURCE_COMMIT_LABEL');
 return values;
}
export function privateToken(filename){
 const info=statSync(filename);if(!info.isFile()||info.size>8192||(info.mode&0o077)!==0)throw Error('PRIVATE_TOKEN_FILE_REQUIRED');
 const token=readFileSync(filename,'utf8').trim();if(!/^uidv2_[A-Za-z0-9_-]{43,128}$/.test(token))throw Error('PRIVATE_CREDENTIAL_FORMAT_INVALID');return token;
}
export const authenticationHeaders=token=>token===null?{}:{Authorization:'Bearer '+token};
export function healthPolicy(data,mode){
 if(typeof data.authRequired!=='boolean'||typeof data.publicSandbox!=='boolean'||data.authRequired===data.publicSandbox||typeof data.authMode!=='string')throw Error('INVALID_HEALTH_AUTH_POLICY');
 if(data.publicSandbox&&data.authMode!=='public-test')throw Error('INVALID_HEALTH_PUBLIC_MODE');
 if(mode==='public'&&(data.authRequired||!data.publicSandbox))throw Error('INVALID_ENDPOINT_NOT_PUBLIC_SANDBOX');
 return {authRequired:data.authRequired,publicSandbox:data.publicSandbox,authMode:data.authMode};
}
export function beforeAuthMode(before,mode){
 // Version-1 receipts predate public mode and were always bearer-authenticated.
 const previous=before.authMode??'bearer';
 if(!['public','bearer'].includes(previous)||previous!==mode)throw Error('INVALID_BEFORE_AUTH_MODE');
 return previous;
}
export function reportWriter(filename,protectedFiles=[]){
 if(protectedFiles.some(path=>resolve(path)===resolve(filename)))throw Error('OUTPUT_MUST_BE_A_NEW_FILE');
 // Exclusive creation refuses existing files and symlinks, including credential
 // aliases. Reports are private by default even though secret values are absent.
 const fd=openSync(filename,'wx',0o600);let closed=false;
 return report=>{try{writeFileSync(fd,JSON.stringify(report,null,2)+'\n');}finally{if(!closed){closeSync(fd);closed=true;}}};
}
export function parsePacket(raw){raw=raw.trimStart();const json=raw.startsWith('{')?raw:raw.split(/\r?\n/).filter(line=>line.startsWith('data:')).at(-1)?.slice(5);if(!json)throw Error('MCP_RESPONSE_INVALID');return JSON.parse(json);}
/** Independent dependency-free decoder for old coverage-only and new same-response
 * value references. All sources remain in this response; never fetch a pointer. */
export function expandStageContextWire(bundle){
 const fail=()=>{throw Error('INVALID_WIRE_CONTEXT_REFERENCE');},forbidden=new Set(['__proto__','prototype','constructor']);
 const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const safe=(v,depth=0)=>{if(depth>64)fail();if(v===null||['string','boolean'].includes(typeof v)||(typeof v==='number'&&Number.isFinite(v)))return;if(Array.isArray(v)){for(const item of v)safe(item,depth+1);return;}if(object(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))){for(const [key,item]of Object.entries(v)){if(forbidden.has(key))fail();safe(item,depth+1);}return;}fail();};
 safe(bundle);const size=v=>Buffer.byteLength(JSON.stringify(v));if(size(bundle)>8*1024*1024)fail();
 if(!object(bundle)||bundle.schemaVersion!=='uid-brands-v2.stage-context/1'||!object(bundle.receipt)||!object(bundle.coverage)||bundle.receipt.coverageRef!=='#/coverage'||Object.hasOwn(bundle.receipt,'requiredRuleIds')||Object.hasOwn(bundle.receipt,'ruleHashes')||!Array.isArray(bundle.coverage.requiredRuleIds)||!object(bundle.coverage.ruleHashes))fail();
 const result=structuredClone(bundle),encode=key=>key.replace(/~/g,'~0').replace(/\//g,'~1');
 const parts=value=>{if(typeof value!=='string'||value.length>2048||!value.startsWith('#/')||/~(?![01])/u.test(value))fail();const keys=value.slice(2).split('/').map(key=>key.replace(/~1/g,'/').replace(/~0/g,'~'));if(keys.length>24||keys.some(key=>!key||forbidden.has(key))||'#/'+keys.map(encode).join('/')!==value)fail();return keys;};
 const at=keys=>{let value=result;for(const key of keys){if(value===null||typeof value!=='object'||!Object.hasOwn(value,key)||(Array.isArray(value)&&!/^(0|[1-9]\d*)$/.test(key)))fail();value=value[key];}return value;};
 const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':object(v)?'{'+Object.keys(v).sort().map(key=>JSON.stringify(key)+':'+canonical(v[key])).join(',')+'}':JSON.stringify(v);
 if(Object.hasOwn(result.receipt,'valueAliases')){
  const aliases=result.receipt.valueAliases;
  if(!object(aliases)||Object.keys(aliases).sort().join(',')!=='entries,schemaVersion'||aliases.schemaVersion!=='uid-brands-v2.value-aliases/1'||!Array.isArray(aliases.entries)||!aliases.entries.length||aliases.entries.length>64||!Array.isArray(result.templateContextRecords))fail();
  let expandedBytes=size(result);const destinations=[],operations=[];
  for(const entry of aliases.entries){
   if(!object(entry)||Object.keys(entry).sort().join(',')!=='path,sha256,source'||typeof entry.sha256!=='string'||!/^[a-f0-9]{64}$/.test(entry.sha256))fail();
   const target=parts(entry.path),source=parts(entry.source);
   if(target[0]!=='templateContextRecords'||!/^(0|[1-9]\d*)$/.test(target[1]||'')||target[2]!=='value'||!['rules','execution','confirmed_references','source_rule_ids'].includes(target[3])||source[0]!=='data'||source[1]!=='portable_quality_playbook'||JSON.stringify(source.slice(2))!==JSON.stringify(target.slice(3)))fail();
   const record=at(target.slice(0,2));if(!object(record)||!Array.isArray(record.paths)||!record.paths.length||!record.paths.every(path=>typeof path==='string'&&/^\/ui_mapping_templates\/(gtk|faq)\/portable_quality_playbook$/.test(path))||!object(record.value))fail();
   if(destinations.some(keys=>(keys.length<=target.length&&keys.every((key,index)=>target[index]===key))||(target.length<=keys.length&&target.every((key,index)=>keys[index]===key))))fail();destinations.push(target);
   if(at(target)!==null)fail();const value=at(source),bytes=size(value);if(bytes<256||bytes>128*1024||sha256(canonical(value))!==entry.sha256)fail();expandedBytes+=bytes-4;if(expandedBytes>8*1024*1024)fail();operations.push({target,value});
  }
  for(const {target,value}of operations)at(target.slice(0,-1))[target.at(-1)]=structuredClone(value);
  delete result.receipt.valueAliases;
 }
 delete result.receipt.coverageRef;result.receipt.requiredRuleIds=structuredClone(result.coverage.requiredRuleIds);result.receipt.ruleHashes=structuredClone(result.coverage.ruleHashes);if(size(result)>8*1024*1024)fail();return result;
}
export const RATE_LIMIT_RETRIES=3;
export const MAX_RETRY_DELAY_MS=60_000;
/** RFC 9110 Retry-After, bounded without shortening a server's requested wait. */
export function retryAfterDelay(value,now=Date.now()){
 if(typeof value!=='string'||value.length>128)return null;
 value=value.trim();let milliseconds;
 if(/^\d+$/.test(value))milliseconds=Number(value)*1000;
 else if(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value))milliseconds=Date.parse(value)-now;
 else return null;
 if(!Number.isFinite(milliseconds)||milliseconds>MAX_RETRY_DELAY_MS)return null;
 return Math.max(1000,milliseconds);
}
function preAdmissionRateLimit(response,packet){
 const e=packet?.error;
 return response.status===429&&response.headers.get('x-uid-request-accepted')==='false'
  &&e?.code==='RATE_LIMIT'&&e.status===429&&e.requestAccepted===false&&e.retryable===true
  &&Number.isFinite(e.retryAfterMs)&&e.retryAfterMs>=0
  &&e.recovery?.action==='RETRY_SAME_REQUEST'&&e.recovery.canonicalRulesRequired===true&&e.recovery.mayBypassCanonical===false;
}
function operationErrorCode(response,packet){
 let code=typeof packet?.error==='string'?packet.error:packet?.error?.code;
 try{if(packet?.result?.isError)code=JSON.parse(packet.result.content[0].text).error.code;}catch{}
 return typeof code==='string'&&/^[A-Z_0-9]{1,80}$/.test(code)?code:response.status===429?'RATE_LIMIT':'REQUEST_REJECTED';
}
/** The optional runtime is only a deterministic test seam; retry bounds are fixed. */
export function createClient(origin,token,operations=[],runtime={}){
 let sequence=0;
 const authHeaders=authenticationHeaders(token),fetcher=runtime.fetch??globalThis.fetch,wait=runtime.wait??((ms,signal)=>sleep(ms,undefined,{signal})),now=runtime.now??Date.now,recoveryEvents=[];
 const send=(path,options={})=>fetcher(origin+path,{...options,redirect:'error',signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(110000)]):AbortSignal.timeout(110000)});
 const waitForRetry=async(ms,signal)=>{signal?.throwIfAborted();await wait(ms,signal);signal?.throwIfAborted();};
 const request=async(path,options={})=>{
  options={...options,...(options.headers?{headers:new Headers(options.headers)}:{})};
  // Safe byte downloads only. REST uploads and all other POSTs are never replayed.
  const safeDownload=(options.method??'GET').toUpperCase()==='GET'&&options.body===undefined&&/^\/v2\/jobs\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/artifacts\/[a-f0-9]{64}$/.test(path);
  for(let attempt=0;;attempt++){
   const response=await send(path,options),delay=response.status===429?retryAfterDelay(response.headers.get('retry-after'),now()):null;
   if(!safeDownload||response.status!==429||delay===null||attempt>=RATE_LIMIT_RETRIES)return response;
   await response.body?.cancel();recoveryEvents.push({transport:'artifact-get',status:429,retryAttempt:attempt+1,delayMs:delay});await waitForRetry(delay,options.signal);
  }
 };
 const rpc=async(method,params={},options={})=>{
  const version=options.version||'2025-06-18';
  // Capture once, before any asynchronous work. Replays keep the exact ID, job,
  // revision, idempotency key and args even if the caller mutates its objects.
  const body=JSON.stringify({jsonrpc:'2.0',...(options.notification?{}:{id:++sequence}),method,params}),name=typeof params.name==='string'?params.name:undefined;
  const headers={...authHeaders,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':version,...(version==='2026-07-28'?{'Mcp-Method':method,...(name?{'Mcp-Name':name}:{})}:{})};
  for(let attempt=0;;attempt++){
   const started=performance.now(),response=await send('/api/mcp',{method:'POST',headers,body,signal:options.signal}),raw=await response.text();let packet=null;
   try{packet=raw?parsePacket(raw):null;}catch(error){if(response.ok)throw error;}
   const record={method,...(name?{name}:{}),protocol:version,status:response.status,responseBytes:Buffer.byteLength(raw),durationMs:Math.round(performance.now()-started),attempt:attempt+1};operations.push(record);
   if(options.allowError)return {response,packet};
   const rejected=preAdmissionRateLimit(response,packet),headerDelay=retryAfterDelay(response.headers.get('retry-after'),now()),bodyDelay=rejected?packet.error.retryAfterMs:null;
   const retryDelay=rejected&&headerDelay!==null&&bodyDelay<=MAX_RETRY_DELAY_MS?Math.max(headerDelay,bodyDelay):null;
   if(rejected&&retryDelay!==null&&attempt<RATE_LIMIT_RETRIES){record.errorCode='RATE_LIMIT';record.requestAccepted=false;record.retryDelayMs=retryDelay;recoveryEvents.push({transport:'mcp',status:429,retryAttempt:attempt+1,delayMs:retryDelay,requestAccepted:false});await waitForRetry(retryDelay,options.signal);continue;}
   if(!response.ok||packet?.error||packet?.result?.isError){const code=operationErrorCode(response,packet);record.errorCode=code;const error=Object.assign(Error('MCP_OPERATION_FAILED_'+code),{code,httpStatus:response.status,retryAttempts:attempt});if(rejected){error.requestAccepted=false;error.retryExhausted=attempt>=RATE_LIMIT_RETRIES;if(retryDelay!==null)error.retryAfterSeconds=Math.ceil(retryDelay/1000);}throw error;}
   return packet?.result;
  }
 };
 return {request,rpc,authHeaders,recoveryEvents,tool:async(name,input)=>JSON.parse((await rpc('tools/call',{name,arguments:input})).content[0].text)};
}
export function safeFailure(error){return {...(Number.isInteger(error.httpStatus)&&error.httpStatus>=100&&error.httpStatus<=599?{httpStatus:error.httpStatus}:{}),...(error.requestAccepted===false?{requestAccepted:false}:{}),...(Number.isInteger(error.retryAttempts)&&error.retryAttempts>=0&&error.retryAttempts<=RATE_LIMIT_RETRIES?{retryAttempts:error.retryAttempts}:{}),...(typeof error.retryExhausted==='boolean'?{retryExhausted:error.retryExhausted}:{}),...(Number.isInteger(error.retryAfterSeconds)&&error.retryAfterSeconds>=1&&error.retryAfterSeconds<=60?{retryAfterSeconds:error.retryAfterSeconds}:{}),code:typeof error.code==='string'&&/^[A-Z_0-9]+$/.test(error.code)?error.code:error.name||'CHECK_FAILED',message:/^(?:MCP_|ISOLATED_|PRIVATE_|INVALID_|REQUIRED_|OUTPUT_)/.test(error.message)?error.message:'A request or assertion failed. Review the last recorded operation; no credentials are included.'};}
export function setupFailure(error){console.error(JSON.stringify({status:'SETUP_FAILED',error:safeFailure(error),credentialsPrinted:false}));process.exitCode=1;}
