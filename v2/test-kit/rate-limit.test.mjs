import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient,ALLOWED_ORIGIN,retryAfterDelay,safeFailure} from './common.mjs';
const rateBody=(extra={})=>({error:{code:'RATE_LIMIT',message:'Synthetic admission limit.',status:429,requestAccepted:false,retryable:true,retryAfterMs:1200,scope:'synthetic-test',recovery:{action:'RETRY_SAME_REQUEST',canonicalRulesRequired:true,mayBypassCanonical:false},...extra}});
const rate=(body=rateBody(),headers={'Retry-After':'2','X-UID-Request-Accepted':'false'})=>Response.json(body,{status:429,headers});
const success=(id=1)=>Response.json({jsonrpc:'2.0',id,result:{content:[{type:'text',text:'{"ok":true}'}]}});
const artifact='/v2/jobs/12345678-1234-1234-1234-123456789abc/artifacts/'+'a'.repeat(64);
function fixture(replies,waitHook=()=>{}){
 const calls=[],waits=[],operations=[];const client=createClient(ALLOWED_ORIGIN,null,operations,{fetch:async(url,options)=>{calls.push({url,options});const reply=replies[Math.min(calls.length-1,replies.length-1)];return typeof reply==='function'?reply():reply;},wait:async(ms,signal)=>{waits.push(ms);await waitHook(ms,signal);},now:()=>Date.parse('2026-11-30T00:00:00Z')});
 return {client,calls,waits,operations};
}

test('pre-admission 429 retries an exact frozen RPC request, preserving identity and current revision',async()=>{
 const params={name:'onepage_submit_plan',arguments:{jobId:'synthetic-job',revision:7,idempotencyKey:'same-request',copy:{title:'original'}}};
 const f=fixture([()=>rate(),()=>rate(),()=>success()],()=>{params.arguments.revision=99;params.arguments.copy.title='mutated while waiting';});
 assert.deepEqual(await f.client.rpc('tools/call',params,{version:'2026-07-28'}),{content:[{type:'text',text:'{"ok":true}'}]});
 assert.equal(f.calls.length,3);assert.deepEqual(f.waits,[2000,2000]);assert.equal(new Set(f.calls.map(c=>c.options.body)).size,1);assert.equal(JSON.parse(f.calls[0].options.body).params.arguments.revision,7);assert.equal(JSON.parse(f.calls[2].options.body).params.arguments.copy.title,'original');assert.ok(f.calls.every(c=>c.options.headers['Mcp-Name']==='onepage_submit_plan'));assert.ok(f.calls.every(c=>!Object.hasOwn(c.options.headers,'Authorization')));
 assert.deepEqual(f.operations.map(r=>r.attempt),[1,2,3]);assert.deepEqual(f.operations.slice(0,2).map(r=>[r.requestAccepted,r.retryDelayMs]),[[false,2000],[false,2000]]);assert.equal(f.client.recoveryEvents.length,2);
 await f.client.rpc('tools/list');assert.equal(JSON.parse(f.calls.at(-1).options.body).id,2);assert.ok(!JSON.stringify(f.operations).includes('idempotencyKey'));
});

test('retry budget is at most three retries and exhaustion reports pre-admission status without replaying more',async()=>{
 const f=fixture([()=>rate()]);let error;try{await f.client.rpc('tools/call',{name:'onepage_package',arguments:{jobId:'synthetic',revision:3}});}catch(e){error=e;}
 assert.equal(f.calls.length,4);assert.deepEqual(f.waits,[2000,2000,2000]);assert.equal(error.code,'RATE_LIMIT');assert.equal(error.requestAccepted,false);assert.equal(error.retryExhausted,true);assert.deepEqual(safeFailure(error),{httpStatus:429,requestAccepted:false,retryAttempts:3,retryExhausted:true,retryAfterSeconds:2,code:'RATE_LIMIT',message:'MCP_OPERATION_FAILED_RATE_LIMIT'});
});

test('allowError exposes the first 429 for negative transport tests without any automatic retry',async()=>{
 const f=fixture([()=>rate()]);const result=await f.client.rpc('tools/list',{}, {allowError:true});assert.equal(result.response.status,429);assert.equal(result.packet.error.requestAccepted,false);assert.equal(f.calls.length,1);assert.deepEqual(f.waits,[]);
});

test('generic, partial or contradictory 429 markers never replay a JSON-RPC mutation',async()=>{
 const responses=[
  ()=>rate({error:'RATE_LIMIT'},{'Retry-After':'2'}),
  ()=>rate(rateBody(),{'Retry-After':'2'}),
  ()=>rate(rateBody({requestAccepted:true})),
  ()=>rate(rateBody({retryable:false})),
  ()=>rate(rateBody({status:200})),
  ()=>rate(rateBody({recovery:{action:'RETRY_SAME_REQUEST',canonicalRulesRequired:true,mayBypassCanonical:true}})),
  ()=>new Response('Upstream busy',{status:429,headers:{'Retry-After':'2','X-UID-Request-Accepted':'false'}}),
 ];
 for(const response of responses){const f=fixture([response]);await assert.rejects(f.client.rpc('tools/call',{name:'onepage_render'}),/MCP_OPERATION_FAILED_RATE_LIMIT/);assert.equal(f.calls.length,1);assert.deepEqual(f.waits,[]);}
});

test('timeouts, network failures, 5xx, conflicts and upstream MCP tool failures do not replay mutations',async()=>{
 const responses=[
  ()=>{throw new TypeError('Synthetic network failure');},
  ()=>{throw new DOMException('Synthetic deadline','TimeoutError');},
  ()=>Response.json(rateBody(),{status:503,headers:{'Retry-After':'2','X-UID-Request-Accepted':'false'}}),
  ()=>Response.json({error:{code:'STALE_REVISION'}},{status:409}),
  ()=>Response.json({error:'UNAUTHORIZED'},{status:401}),
  ()=>Response.json({error:'FORBIDDEN'},{status:403}),
  ()=>Response.json({jsonrpc:'2.0',id:1,result:{isError:true,content:[{type:'text',text:JSON.stringify({error:{code:'CANONICAL_READ_RATE_LIMITED',retryable:true,retryAfterMs:2000}})}]}}),
 ];
 for(const response of responses){const f=fixture([response]);await assert.rejects(f.client.rpc('tools/call',{name:'onepage_submit_research'}));assert.equal(f.calls.length,1);assert.deepEqual(f.waits,[]);}
});

test('Retry-After supports integer seconds and HTTP date, never retries earlier than a delay exceeding its 60-second bound',async()=>{
 const now=Date.parse('2026-11-30T00:00:00Z');assert.equal(retryAfterDelay('0',now),1000);assert.equal(retryAfterDelay('60',now),60000);assert.equal(retryAfterDelay('Mon, 30 Nov 2026 00:00:03 GMT',now),3000);assert.equal(retryAfterDelay('Sun, 29 Nov 2026 23:59:59 GMT',now),1000);
 for(const value of [null,'','-1','1.5','tomorrow','Infinity','61','1'.repeat(129),'Mon, 30 Nov 2026 00:01:01 GMT'])assert.equal(retryAfterDelay(value,now),null);
 for(const [header,bodyDelay] of [['61',1200],['invalid',1200],[null,1200],['2',60001],['2',-1],['2',null]]){
  const f=fixture([()=>rate(rateBody({retryAfterMs:bodyDelay}),{'X-UID-Request-Accepted':'false',...(header===null?{}:{'Retry-After':header})})]);await assert.rejects(f.client.rpc('tools/list'));assert.equal(f.calls.length,1);assert.deepEqual(f.waits,[]);
 }
 const bodyLonger=fixture([()=>rate(rateBody({retryAfterMs:2500}),{'Retry-After':'2','X-UID-Request-Accepted':'false'}),()=>success()]);await bodyLonger.client.rpc('tools/list');assert.deepEqual(bodyLonger.waits,[2500]);
});

test('only raw artifact GETs retry generic 429; uploads and other raw requests are not replayed',async()=>{
 const f=fixture([()=>new Response('busy',{status:429,headers:{'Retry-After':'1'}}),()=>new Response('actual artifact bytes',{status:200})]);const result=await f.client.request(artifact);assert.equal(await result.text(),'actual artifact bytes');assert.equal(f.calls.length,2);assert.deepEqual(f.waits,[1000]);assert.equal(f.client.recoveryEvents[0].transport,'artifact-get');
 for(const [path,options] of [[artifact,{method:'POST',body:'uncertain upload'}],['/api/mcp',{method:'POST',body:'{}'}],['/healthz',{}]]){
  const once=fixture([()=>rate()]);assert.equal((await once.client.request(path,options)).status,429);assert.equal(once.calls.length,1);assert.deepEqual(once.waits,[]);
 }
 const exhausted=fixture([()=>rate()]);assert.equal((await exhausted.client.request(artifact)).status,429);assert.equal(exhausted.calls.length,4);assert.equal(exhausted.waits.length,3);
});

test('abort during retry waiting prevents any later RPC or artifact attempt',async()=>{
 for(const transport of ['rpc','artifact']){
  const controller=new AbortController(),f=fixture([()=>rate()],()=>controller.abort());
  await assert.rejects(transport==='rpc'?f.client.rpc('tools/list',{}, {signal:controller.signal}):f.client.request(artifact,{signal:controller.signal}),error=>error.name==='AbortError');assert.equal(f.calls.length,1);
 }
});

test('raw download retry retains the original credential headers when caller options change during the wait',async()=>{
 const headers={Authorization:'Bearer synthetic-original'},options={headers},f=fixture([()=>rate(),()=>new Response('bytes')],()=>{headers.Authorization='Bearer synthetic-changed';options.method='POST';options.body='must not be sent';});
 assert.equal(await(await f.client.request(artifact,options)).text(),'bytes');assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.options.headers.get('Authorization')==='Bearer synthetic-original'));assert.ok(f.calls.every(c=>c.options.body===undefined));assert.ok(!JSON.stringify(f.operations).includes('synthetic-original'));
});
