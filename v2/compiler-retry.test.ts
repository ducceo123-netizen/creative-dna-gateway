import test from 'node:test';
import assert from 'node:assert/strict';
import { CANONICAL_COMPILER_URL, CANONICAL_COMPILE_TIMEOUT_MS, CanonicalReadError, compileCanonical, type CompileInput } from './compiler.ts';
import { contentHash } from './rules.ts';

// Synthetic offline canonical packet; no network, generation or production mutation.
const packet={resolved:{brand:'pawfecthouse',branch:'onepage-system'},dynamic_job:{source_url:null},execution:['all-original-steps'],assets:[{slot:'original-slot'}],hard_gates:{review:'REQUIRED'},unknown_future_contract:{text:'Keep exact canonical text.',nested:[null,0,false,{value:'full text'}]}};
const input:CompileInput={brand:'pawfecthouse'};
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const caught=(promise:Promise<unknown>)=>promise.then(()=>{throw Error('EXPECTED_REJECTION');},error=>error as CanonicalReadError);
function verifyFailure(error:CanonicalReadError,expected:Partial<CanonicalReadError>){
  assert.ok(error instanceof CanonicalReadError);for(const [key,value] of Object.entries(expected))assert.deepEqual((error as any)[key],value);
  assert.equal(error.recovery.canonicalRulesRequired,true);assert.equal(error.recovery.mayBypassCanonical,false);
  assert.match(error.recovery.instruction,/do not infer missing rules, skip gates, claim completion, or create an independent HTML fallback/);
  assert.match(error.recovery.instruction,/Reload any existing job state and reconcile its revision/);
  assert.match(error.recovery.instruction,/Do not automatically replay the enclosing V2 operation/);
  assert.equal('requestAccepted' in error,false);
}

test('429 retries once after Retry-After with identical read-only body and exact canonical packet',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.UTC(2026,10,30)});
  const request:CompileInput={...input,research:{summary:'Original public research'}},calls:{url:string;init:RequestInit}[]=[];
  const result=compileCanonical(request,async(url,init)=>{
    calls.push({url:String(url),init:init!});
    return calls.length===1?new Response('not forwarded',{status:429,headers:{'Retry-After':'1'}}):Response.json(packet);
  });
  await settle();assert.equal(calls.length,1);(request.research as any).summary='Mutated by caller while waiting';
  t.mock.timers.tick(999);await settle();assert.equal(calls.length,1);
  t.mock.timers.tick(1);const actual=await result;
  assert.equal(calls.length,2);assert.equal(calls[0].init.body,calls[1].init.body);assert.match(String(calls[1].init.body),/Original public research/);
  for(const call of calls){assert.equal(call.url,CANONICAL_COMPILER_URL);assert.equal(call.init.method,'POST');assert.equal(call.init.redirect,'error');assert.equal(call.init.cache,'no-store');assert.equal(new Headers(call.init.headers).has('authorization'),false);}
  assert.deepEqual(actual,packet);assert.equal(contentHash(actual),contentHash(packet));
});

test('long, malformed and excessive Retry-After never cause an early automatic retry',async()=>{
  for(const [header,delay] of [['61',61_000],['86400',86_400_000],['nonsense',null],['1.5',null],['Mon, 30 Nov 2026 00:00:01',null],['Mon, 31 Nov 2026 00:00:01 GMT',null],['9'.repeat(200),null]] as const){
    let calls=0;
    const error=await caught(compileCanonical(input,async()=>{calls++;return new Response('sensitive upstream text',{status:429,headers:{'Retry-After':header}});}));
    assert.equal(calls,1);verifyFailure(error,{code:'CANONICAL_READ_HTTP_429',status:429,upstreamStatus:429,retryable:true,retryAfterMs:delay,attempts:1});
    assert.equal(error.recovery.action,'RETRY_CANONICAL_READ');assert.doesNotMatch(JSON.stringify(error),/sensitive upstream text/);
  }
});

test('a full upstream 60-second rate window is retried internally without replaying any V2 mutation',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});let calls=0;
  const pending=compileCanonical(input,async()=>++calls===1?new Response(null,{status:429,headers:{'Retry-After':'60'}}):Response.json(packet));
  await settle();t.mock.timers.tick(59_999);await settle();assert.equal(calls,1);
  t.mock.timers.tick(1);assert.deepEqual(await pending,packet);assert.equal(calls,2);
});

test('a server delay that cannot fit the remaining deadline returns recovery without an early second read',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});let calls=0,resolve!:(response:Response)=>void;
  const pending=caught(compileCanonical(input,async()=>{calls++;return new Promise<Response>(r=>{resolve=r;});}));
  await settle();t.mock.timers.tick(70_000);resolve(new Response(null,{status:429,headers:{'Retry-After':'30'}}));
  verifyFailure(await pending,{code:'CANONICAL_READ_HTTP_429',status:429,retryAfterMs:30_000,attempts:1,retryable:true});assert.equal(calls,1);
});

test('HTTP-date Retry-After is respected and second transient response returns its own recovery metadata',async t=>{
  const now=Date.UTC(2026,10,30);t.mock.timers.enable({apis:['setTimeout','Date'],now});let calls=0;
  const pending=caught(compileCanonical(input,async()=>{
    calls++;return new Response(null,{status:calls===1?503:429,headers:{'Retry-After':calls===1?new Date(now+2000).toUTCString():'30'}});
  }));
  await settle();t.mock.timers.tick(1999);await settle();assert.equal(calls,1);t.mock.timers.tick(1);
  verifyFailure(await pending,{code:'CANONICAL_READ_HTTP_429',status:429,upstreamStatus:429,retryable:true,retryAfterMs:30_000,attempts:2});assert.equal(calls,2);
});

test('only bounded transient HTTP reads retry; nontransient errors preserve safe legacy machine messages',async()=>{
  for(const status of [502,503,504]){
    let calls=0;const actual=await compileCanonical(input,async()=>++calls===1?new Response(null,{status,headers:{'Retry-After':'0'}}):Response.json(packet));
    assert.equal(calls,2);assert.deepEqual(actual,packet);
  }
  for(const status of [400,401,403,404,500]){
    let calls=0;const error=await caught(compileCanonical(input,async()=>{calls++;return new Response('private detail',{status});}));
    assert.equal(calls,1);verifyFailure(error,{code:'CANONICAL_READ_HTTP_'+status,status:502,upstreamStatus:status,retryable:false,attempts:1});
    assert.equal(String(error),'Error: CANONICAL_READ_HTTP_'+status);assert.equal(error.recovery.action,'RESOLVE_CANONICAL_READ_BLOCKER');
  }
});

test('network and streamed transport errors retry at most once without exposing raw errors',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});let calls=0;
  const pending=caught(compileCanonical(input,async()=>{calls++;throw new Error('secret backend address and credential');}));
  await settle();assert.equal(calls,1);t.mock.timers.tick(250);
  const error=await pending;verifyFailure(error,{code:'CANONICAL_READ_UNAVAILABLE',status:503,upstreamStatus:null,retryable:true,retryAfterMs:null,attempts:2});
  assert.equal(calls,2);assert.equal(String(error),'Error: CANONICAL_READ_UNAVAILABLE');assert.doesNotMatch(JSON.stringify(error),/secret backend/);
  calls=0;
  const streamed=compileCanonical(input,async()=>++calls===1?new Response(new ReadableStream({start(controller){controller.error(new Error('private stream failure'));}})):Response.json(packet));
  await settle();t.mock.timers.tick(250);assert.deepEqual(await streamed,packet);assert.equal(calls,2);
});

test('malformed, unsafe or mismatched successful packets fail closed without retry',async()=>{
  const responses:[()=>Response,string][]=[
    [()=>new Response('{broken'),'CANONICAL_RESPONSE_INVALID_JSON'],
    [()=>Response.json([]),'CANONICAL_RESPONSE_INVALID'],
    [()=>new Response('{"__proto__":{"bad":true}}'),'CANONICAL_RESPONSE_INVALID'],
    [()=>Response.json({...packet,resolved:{brand:'giftsoul',branch:'onepage-system'}}),'CANONICAL_ROUTE_MISMATCH'],
    [()=>Response.json({...packet,dynamic_job:{source_url:'https://pawfecthouse.com/products/other'}}),'CANONICAL_SOURCE_MISMATCH'],
    [()=>Response.json({...packet,execution:null}),'CANONICAL_RESPONSE_INVALID'],
  ];
  for(const [response,code] of responses){let calls=0;const error=await caught(compileCanonical(input,async()=>{calls++;return response();}));assert.equal(calls,1);verifyFailure(error,{code,status:502,upstreamStatus:200,retryable:false,attempts:1});}
});

test('one overall deadline includes retry delay and a subsequent fetch that ignores abort',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});let calls=0,signal:AbortSignal|undefined;
  const pending=caught(compileCanonical(input,async(_url,init)=>{calls++;signal=init!.signal!;return calls===1?new Response(null,{status:429,headers:{'Retry-After':'60'}}):new Promise<Response>(()=>{});}));
  await settle();t.mock.timers.tick(60_000);await settle();assert.equal(calls,2);
  t.mock.timers.tick(CANONICAL_COMPILE_TIMEOUT_MS-60_001);await settle();assert.equal(signal?.aborted,false);
  t.mock.timers.tick(1);verifyFailure(await pending,{code:'CANONICAL_READ_TIMEOUT',status:504,upstreamStatus:null,retryable:true,attempts:2});assert.equal(signal?.aborted,true);
});

test('deadline covers a hanging body, cancels it and never returns a partial packet',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});let cancelled=false,calls=0;
  const pending=caught(compileCanonical(input,async()=>{calls++;return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{"resolved":'));},cancel(){cancelled=true;}}));}));
  await settle();t.mock.timers.tick(CANONICAL_COMPILE_TIMEOUT_MS);
  verifyFailure(await pending,{code:'CANONICAL_READ_TIMEOUT',retryable:true,attempts:1});await settle();assert.equal(cancelled,true);assert.equal(calls,1);
});

test('late ignored-abort responses are cancelled, and successful calls never become evidence caches',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});let resolve!:(response:Response)=>void,cancelled=false;
  const pending=caught(compileCanonical(input,async()=>new Promise<Response>(r=>{resolve=r;})));
  await settle();t.mock.timers.tick(CANONICAL_COMPILE_TIMEOUT_MS);verifyFailure(await pending,{code:'CANONICAL_READ_TIMEOUT',attempts:1});
  resolve(new Response(new ReadableStream({cancel(){cancelled=true;}})));await settle();assert.equal(cancelled,true);
  let calls=0;const fetcher:typeof fetch=async()=>{calls++;return Response.json(packet);};
  assert.deepEqual(await compileCanonical(input,fetcher),packet);assert.deepEqual(await compileCanonical(input,fetcher),packet);assert.equal(calls,2);
});
