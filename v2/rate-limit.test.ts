import test from 'node:test';
import assert from 'node:assert/strict';
import { RequestRateLimiter, classifyPublicRequest } from './rate-limit.ts';
import { PUBLIC_TEST_OWNER, PUBLIC_TEST_SUBJECT, type Principal } from './auth.ts';

const anonymous:Principal={owner:PUBLIC_TEST_OWNER,subject:PUBLIC_TEST_SUBJECT,role:'reviewer',auth:'public-test'};
const principal=(owner='tenant:a',subject='subject:a'):Principal=>({owner,subject,role:'operator',auth:'test-token'});
const jobA='00000000-0000-4000-8000-000000000001',jobB='00000000-0000-4000-8000-000000000002',jobC='00000000-0000-4000-8000-000000000003';
const rpc=(name:string,args:Record<string,unknown>={})=>({method:'POST',path:'/api/mcp',body:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}});
test('preview files have a bounded independent lane so browser image requests cannot consume rules capacity',()=>{
 const root=`/v2/jobs/${jobA}/previews/${'a'.repeat(64)}/`;
 for(const file of ['review.html','styles.css',`assets/${'b'.repeat(64)}.webp`])assert.deepEqual(classifyPublicRequest({method:'GET',path:root+file}),{lane:'preview',jobId:jobA});
 for(const file of ['index.html','preview-manifest.json','assets/unknown.webp','review.html/extra'])assert.deepEqual(classifyPublicRequest({method:'GET',path:root+file}),{lane:'other'});
 assert.deepEqual(classifyPublicRequest({method:'POST',path:root+'review.html'}),{lane:'other'});
 const limiter=new RequestRateLimiter({now:()=>0});
 for(let i=0;i<60;i++)assert.equal(limiter.consume(anonymous,{lane:'preview',jobId:jobA}),null);
 assert.ok(limiter.consume(anonymous,{lane:'preview',jobId:jobA}));
 assert.equal(limiter.consume(anonymous,{lane:'context',jobId:jobA}),null);
 assert.equal(limiter.consume(anonymous,{lane:'preview',jobId:jobB}),null);
});
function limited(value:ReturnType<RequestRateLimiter['consume']>){assert.ok(value);assert.equal(typeof value.scope,'string');assert.ok(value.scope.length>0);assert.ok(Number.isInteger(value.retryAfterMs)&&value.retryAfterMs>0);assert.equal(value.retryAfterSeconds,Math.ceil(value.retryAfterMs/1000));return value;}

test('unrelated anonymous traffic and protocol handshakes do not spend canonical context capacity',()=>{
 const limiter=new RequestRateLimiter({now:()=>0,publicLimits:{other:2,protocol:3,context:5},jobLimit:3});
 for(let i=0;i<2;i++)assert.equal(limiter.consume(anonymous,{lane:'other'}),null);
 limited(limiter.consume(anonymous,{lane:'other'}));
 for(let i=0;i<3;i++)assert.equal(limiter.consume(anonymous,{lane:'protocol'}),null);
 limited(limiter.consume(anonymous,{lane:'protocol'}));
 assert.equal(limiter.consume(anonymous,{lane:'context',jobId:jobA}),null);
 assert.equal(limiter.consume(anonymous,{lane:'context',jobId:jobB}),null);
});

test('one exhausted public job cannot spend another job allowance; rotating jobs remains globally bounded',()=>{
 const limiter=new RequestRateLimiter({now:()=>0,publicLimits:{context:4,work:4},jobLimit:2});
 for(let i=0;i<2;i++)assert.equal(limiter.consume(anonymous,{lane:'context',jobId:jobA}),null);
 for(let i=0;i<10;i++)limited(limiter.consume(anonymous,{lane:'context',jobId:jobA}));
 // Denials must not consume the other job's remaining shared lane allowance.
 for(let i=0;i<2;i++)assert.equal(limiter.consume(anonymous,{lane:'context',jobId:jobB}),null);
 limited(limiter.consume(anonymous,{lane:'context',jobId:jobC}));
 assert.equal(limiter.consume(anonymous,{lane:'work',jobId:jobA}),null);
 assert.equal(limiter.consume(anonymous,{lane:'work',jobId:jobA}),null);
 limited(limiter.consume(anonymous,{lane:'work',jobId:jobA}));
});

test('default public per-lane and per-job bounds remain finite; private request allowance stays120',()=>{
 const limits={context:240,protocol:120,work:120,artifact:120,preview:240,intake:30,other:30} as const;
 for(const [lane,count]of Object.entries(limits)){
  const limiter=new RequestRateLimiter({now:()=>0});
  for(let i=0;i<count;i++)assert.equal(limiter.consume(anonymous,{lane:lane as keyof typeof limits}),null);
  limited(limiter.consume(anonymous,{lane:lane as keyof typeof limits}));
 }
 const jobLimiter=new RequestRateLimiter({now:()=>0});for(let i=0;i<60;i++)assert.equal(jobLimiter.consume(anonymous,{lane:'context',jobId:jobA}),null);limited(jobLimiter.consume(anonymous,{lane:'context',jobId:jobA}));assert.equal(jobLimiter.consume(anonymous,{lane:'context',jobId:jobB}),null);
 const privateLimiter=new RequestRateLimiter({now:()=>0});for(let i=0;i<120;i++)assert.equal(privateLimiter.consume(principal(),{lane:i%2?'context':'work'}),null);limited(privateLimiter.consume(principal(),{lane:'protocol'}));assert.equal(privateLimiter.consume(anonymous,{lane:'context'}),null);
});

test('private limits bind unambiguous owner+subject tuples and never depend on traffic lane',()=>{
 const limiter=new RequestRateLimiter({now:()=>0,privateLimit:1});
 const a=principal('tenant:a','same-subject'),b=principal('tenant:b','same-subject');
 assert.equal(limiter.consume(a,{lane:'context',jobId:jobA}),null);limited(limiter.consume(a,{lane:'work',jobId:jobB}));assert.equal(limiter.consume(b,{lane:'context'}),null);
 // Delimiter concatenation must not accidentally merge two different tuples.
 assert.equal(limiter.consume(principal('a:b','c'),{lane:'other'}),null);
 assert.equal(limiter.consume(principal('a','b:c'),{lane:'other'}),null);
 limited(limiter.consume({...a,auth:'jwt'},{lane:'artifact'}));
});

test('retry delay rounds up and the exact window boundary restores allowance without a live wait',()=>{
 let now=1000;const limiter=new RequestRateLimiter({now:()=>now,windowMs:60_000,privateLimit:1});
 assert.equal(limiter.consume(principal(),{lane:'context'}),null);let rejection=limited(limiter.consume(principal(),{lane:'context'}));assert.equal(rejection.retryAfterMs,60_000);assert.equal(rejection.retryAfterSeconds,60);
 now=60_001;rejection=limited(limiter.consume(principal(),{lane:'context'}));assert.equal(rejection.retryAfterMs,999);assert.equal(rejection.retryAfterSeconds,1);
 now=61_000;assert.equal(limiter.consume(principal(),{lane:'context'}),null);
});

test('bounded bucket capacity rejects new identities but preserves existing buckets and admits after expiry',()=>{
 let now=0;const limiter=new RequestRateLimiter({now:()=>now,maxBuckets:3,privateLimit:2,windowMs:1000});
 for(let i=0;i<3;i++)assert.equal(limiter.consume(principal('tenant:'+i),{lane:'other'}),null);
 for(let i=0;i<20;i++)limited(limiter.consume(principal('unadmitted:'+i),{lane:'other'}));
 assert.equal(limiter.consume(principal('tenant:0'),{lane:'context'}),null);
 now=1000;assert.equal(limiter.consume(principal('after-expiry'),{lane:'context'}),null);
});

test('classifier partitions actual MCP tools without accepting caller-selected lanes or invalid job identities',()=>{
 for(const name of ['onepage_get_state','onepage_get_stage_context','onepage_get_rule_or_evidence','onepage_get_full_context','onepage_get_telemetry'])assert.deepEqual(classifyPublicRequest(rpc(name,{jobId:jobA,lane:'work'})),{lane:'context',jobId:jobA});
 for(const name of ['onepage_read_artifact','onepage_upload_artifact'])assert.deepEqual(classifyPublicRequest(rpc(name,{jobId:jobA})),{lane:'artifact',jobId:jobA});
 for(const name of ['onepage_submit_research','onepage_submit_plan','onepage_submit_asset','onepage_submit_qc','onepage_advance','onepage_revision','onepage_render','onepage_approve','onepage_package'])assert.deepEqual(classifyPublicRequest(rpc(name,{jobId:jobA})),{lane:'work',jobId:jobA});
 assert.deepEqual(classifyPublicRequest(rpc('onepage_start',{jobId:jobA})),{lane:'intake'});
 for(const value of ['../private','not-a-uuid','00000000-0000-0000-0000-00000000000',{},null])assert.equal(classifyPublicRequest(rpc('onepage_get_state',{jobId:value})).jobId,undefined);
 assert.deepEqual(classifyPublicRequest(rpc('invented_tool',{jobId:jobA,lane:'context'})),{lane:'other'});
});

test('protocol and artifact URI/REST classification use exact shapes, never headers or arbitrary paths',()=>{
 for(const method of ['initialize','ping','tools/list','resources/list','resources/templates/list','notifications/initialized'])assert.deepEqual(classifyPublicRequest({method:'POST',path:'/api/mcp',body:{jsonrpc:'2.0',method,params:{jobId:jobA}}}),{lane:'protocol'});
 const digest='a'.repeat(64),resource=(uri:string)=>({method:'POST',path:'/api/mcp',body:{jsonrpc:'2.0',method:'resources/read',params:{uri}}});
 assert.deepEqual(classifyPublicRequest(resource(`uid-v2://artifacts/${jobA}/${digest}`)),{lane:'artifact',jobId:jobA});
 for(const uri of [`https://example.test/${jobA}/${digest}`,`uid-v2://artifacts/${jobA}/bad`,`uid-v2://artifacts/${jobA}/${digest}?owner=private`,`uid-v2://artifacts/../${digest}`])assert.deepEqual(classifyPublicRequest(resource(uri)),{lane:'other'});
 assert.deepEqual(classifyPublicRequest({method:'POST',path:`/v2/jobs/${jobA}/artifacts`}),{lane:'artifact',jobId:jobA});
 assert.deepEqual(classifyPublicRequest({method:'GET',path:`/v2/jobs/${jobA}/artifacts/${digest}`}),{lane:'artifact',jobId:jobA});
 for(const path of ['/missing','/v2/jobs/invalid/artifacts',`/v2/jobs/${jobA}/artifacts/${digest}/extra`])assert.deepEqual(classifyPublicRequest({method:'GET',path,headers:{'x-forwarded-for':'192.0.2.1','mcp-name':'onepage_get_stage_context'}} as any),{lane:'other'});
 for(const body of [null,[],{method:'tools/call',params:null},{method:'unknown'},'malformed'])assert.deepEqual(classifyPublicRequest({method:'POST',path:'/api/mcp',body}),{lane:'other'});
});
