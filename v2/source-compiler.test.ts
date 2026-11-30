import test from 'node:test';
import assert from 'node:assert/strict';
import { compileForJob, assessForJob, validateCompileInput, CANONICAL_COMPILER_URL, type CompileInput } from './compiler.ts';
import { createOnepageNamedProductSourceResolver, type NamedProductSourceResolution } from './source-catalog.ts';
import { assertSourceState, createSourceState, sourceIssues, sourceResearchContext } from './source-state.ts';
import { contentHash, createSnapshot, fullContext, OBSERVED_EXECUTION, type Packet } from './rules.ts';

// Synthetic offline fixtures. Catalog metadata never certifies product/media inspection.
const input:CompileInput={brand:'pawfecthouse',product_line:'Oven Skirt'};
const graph='https://pawfecthouse.com/api/2026-10/graphql.json';
function graphResponse(ids=[1,2,3,4]){return Response.json({data:{products:{nodes:ids.map(id=>({id:`gid://shopify/Product/${id}`,title:`Fixture ${id}`,handle:`fixture-${id}`,productType:'Oven Skirt'})),pageInfo:{hasNextPage:false,endCursor:null}}}});}
function packet(source_url:string|null):Packet{return {resolved:{brand:'pawfecthouse',branch:'onepage-system'},dynamic_job:{source_url,source_type:source_url?'collection':'unknown'},execution:[...OBSERVED_EXECUTION],assets:[{slot:'banner_desktop'}],hard_gates:{content_approval:'AUTO_CONTINUE_NO_INTERMEDIATE_CONTENT_SIGNOFF'},acquisition_contract:{min_verified_designs:4},creative_quality_contract:{status:'COMPILED',revision:'synthetic:source',rules:[{id:'test.full-rule',instruction:'Keep this exact canonical instruction.',sources:[{locator:'synthetic:fixture'}]}]},unknown_future_contract:{rule:'Preserve unknown fields.',value:[null,3]},research_validation:{status:'OLD_COMPILER_ASSESSMENT_RETAINED'},content_plan_assessment:{content_approval:'STILL_REQUIRED'}};}
async function resolved(){return createOnepageNamedProductSourceResolver({requestStartIntervalMs:0})(input as {brand:string;product_line:string},async()=>graphResponse());}
async function state(){return createSourceState({brand:input.brand,productLine:input.product_line!},await resolved());}
function fetcherFor(raw:Packet,calls:any[]=[]):typeof fetch{return async(url,init)=>{calls.push({url:String(url),init,body:JSON.parse(String(init?.body))});return String(url)===CANONICAL_COMPILER_URL?Response.json(raw):graphResponse();};}

test('V2 independently resolves name-only with old compiler; canonical packet/hash and all execution remain exact',async()=>{
  const raw=packet(graph),before=structuredClone(raw),calls:any[]=[];
  const result=await compileForJob(input,{fetcher:fetcherFor(raw,calls),resolveSource:createOnepageNamedProductSourceResolver({requestStartIntervalMs:0})});
  assert.equal(calls.length,2);assert.equal(calls[0].url,graph);assert.equal(calls[1].url,CANONICAL_COMPILER_URL);
  assert.deepEqual(calls[1].body,{...input,source_url:graph,source_type:'collection'});
  assert.equal(new Headers(calls[0].init.headers).has('authorization'),false);assert.equal(new Headers(calls[1].init.headers).has('authorization'),false);
  assert.deepEqual(result.packet,before);assert.equal(result.assessment.canonicalHash,contentHash(before));
  assert.equal(result.packet.research_validation.status,'OLD_COMPILER_ASSESSMENT_RETAINED');assert.deepEqual(result.assessment.source_issues,[]);
  assert.equal(result.assessment.research_validation.status,'AWAITING_RESEARCH');assert.equal(result.assessment.contentApprovalPolicy,'AUTO_CONTINUE_WITHIN_AUTHORIZED_SCOPE');
  assert.equal(result.source!.resolution.pixels_inspected,false);assert.equal(result.source!.resolution.pdp_review_required,true);assert.equal(result.source!.resolution.whole_store_scan_complete,false);
  const snapshot=createSnapshot(result.packet,{sourceUrl:CANONICAL_COMPILER_URL,observedAt:new Date().toISOString(),baselineCommit:'87bf39d1f38eb1d0baee159b921efbd7e3aaf923',visibility:'synthetic'});
  assert.deepEqual(fullContext(snapshot),before);assert.deepEqual(result.packet.execution,OBSERVED_EXECUTION);
});

test('future compiler scope must agree; unknown source guards and changed complete pools fail closed',async()=>{
  const resolution=await resolved(),raw={...packet(graph),named_product_scope:resolution};
  const good=await compileForJob(input,{fetcher:fetcherFor(raw),resolveSource:async()=>structuredClone(resolution)});
  assert.deepEqual(good.assessment.source_issues,[]);assert.deepEqual(good.packet,raw);
  const mutations=[
    (p:Packet)=>{p.named_product_scope.products[0].url='https://pawfecthouse.com/products/unrelated';},
    (p:Packet)=>{p.named_product_scope.products.pop();},
    (p:Packet)=>{p.named_product_scope.evidence.authority='PUBLIC_SHOPIFY_JSON_CATALOG';},
    (p:Packet)=>{p.named_product_scope.whole_store_scan_complete=true;},
    (p:Packet)=>{p.source_execution_guard={status:'FUTURE_UNKNOWN'};},
  ];
  for(const mutate of mutations){const next=structuredClone(raw);mutate(next);const result=await compileForJob(input,{fetcher:fetcherFor(next),resolveSource:async()=>structuredClone(resolution)});assert.ok(result.assessment.source_issues.length);assert.equal(result.assessment.readiness.content_authoring,'BLOCKED');assert.deepEqual(result.packet,next);}
});

test('explicit URL wins over product-line hints, while raw inventory URLs and caller scope proof stay untrusted',async()=>{
  const source_url='https://pawfecthouse.com/products/fixture-1',calls:any[]=[];
  const result=await compileForJob({...input,source_url,source_type:'product'},{fetcher:fetcherFor(packet(source_url),calls),resolveSource:async()=>{throw Error('MUST_NOT_RESOLVE');}});
  assert.equal(result.source,null);assert.equal(calls.length,1);assert.equal(calls[0].body.source_url,source_url);
  for(const source_url of [graph,'https://pawfecthouse.com/products.json','https://giftsoul.co/api/2026-10/graphql.json','https://pawfecthouse.com/api/2027-01/graphql.json','https://evil.example/products/a'])assert.throws(()=>validateCompileInput({...input,source_url}),/SOURCE_OUTSIDE_BRAND_SCOPE/);
  await assert.rejects(()=>compileForJob({...input,named_product_scope:awaitableProof} as any),/Unrecognized key/);
  const fresh=await compileForJob({...input,research:{productTypeScope:awaitableProof}},{fetcher:fetcherFor(packet(graph)),resolveSource:async()=>{throw Error('FRESH_RESOLUTION_REQUIRED');}}).then(()=>false,(error)=>/FRESH_RESOLUTION_REQUIRED/.test(String(error)));
  assert.equal(fresh,true);
});
const awaitableProof={status:'RESOLVED',catalog_complete:true,products:[]};

test('durable partial receipt resumes server cursor and controlled restart never trusts persisted partial rows',async()=>{
  const resolver=createOnepageNamedProductSourceResolver({requestStartIntervalMs:0,preferStorefront:false});
  const partial=await resolver(input as any,async(url)=>{
    const page=Number(new URL(String(url)).searchParams.get('page'));
    return Response.json({products:page===1?[{id:1,title:'Fixture 1',handle:'fixture-1',product_type:'Oven Skirt'}]:[]});
  },{maxTotalBytes:100,concurrency:1});
  assert.equal(partial.status,'IN_PROGRESS');
  const previous=createSourceState({brand:input.brand,productLine:input.product_line!},partial),stored=JSON.parse(JSON.stringify(previous));
  const calls:any[]=[];let count=0;
  const result=await compileForJob(input,{previousSource:stored,fetcher:fetcherFor(packet(graph)),resolveSource:async request=>{
    calls.push(request);if(++count===1)return {...structuredClone(partial),status:'BLOCKED',issues:['CATALOG_SCAN_UNAVAILABLE']} as NamedProductSourceResolution;
    return resolved();
  }});
  assert.equal(calls[0].scan_id,partial.scan_id);assert.equal(calls[1].scan_id,undefined);assert.equal(result.source!.restartedAfterCursorLoss,true);
  assert.equal(result.source!.resolution.status,'RESOLVED');assert.equal(result.source!.resolution.products.length,4);
  const incomplete=await compileForJob(input,{previousSource:stored,fetcher:fetcherFor(packet(partial.source_url)),resolveSource:async()=>structuredClone(partial)});
  assert.ok(incomplete.assessment.source_issues.includes('NAMED_SOURCE_IN_PROGRESS'));assert.equal(incomplete.assessment.readiness.asset_generation,'BLOCKED');
});

test('complete source receipts refresh every call; stable scope hash ignores observation time only',async()=>{
  const previous=await state(),requests:any[]=[],fresh=structuredClone(previous.resolution);
  fresh.evidence.observed_at=new Date(Date.parse(fresh.evidence.observed_at)-1000).toISOString();
  fresh.evidence.elapsed_ms+=1;
  const result=await compileForJob(input,{previousSource:previous,fetcher:fetcherFor(packet(graph)),resolveSource:async req=>{requests.push(req);return fresh;}});
  assert.equal(requests.length,1);assert.equal(requests[0].scan_id,undefined);assert.equal(result.source!.scopeHash,previous.scopeHash);assert.notEqual(result.source!.hash,previous.hash);
  fresh.products[0].title='Changed actual title';assert.notEqual(createSourceState(previous.request,fresh).scopeHash,previous.scopeHash);
});

test('state validates bound identity, authority, pagination, JSON hash and immutable cloned outputs',async()=>{
  const original=await state();assertSourceState(JSON.parse(JSON.stringify(original)),input);
  for(const mutate of [
    (s:any)=>{s.resolution.products[0].url='https://giftsoul.co/products/fixture-1';},
    (s:any)=>{s.request.productLine='Apron';},
    (s:any)=>{s.resolution.evidence.authority='CALLER_REPORTED';},
    (s:any)=>{s.resolution.scan_complete=false;},
    (s:any)=>{s.resolution.pixels_inspected=true;},
    (s:any)=>{s.scopeHash='0'.repeat(64);},
  ]){const next=structuredClone(original);mutate(next);assert.throws(()=>assertSourceState(next,input));const {hash,...base}=next;next.hash=contentHash(base);assert.throws(()=>assertSourceState(next,input));}
  assert.throws(()=>assertSourceState(original,{brand:'giftsoul',product_line:'Oven Skirt'}));
  assert.throws(()=>assertSourceState(original,{...input,source_url:'https://pawfecthouse.com/products/fixture-1'}));
  const ctx=sourceResearchContext(original);ctx.named_product_scope!.products[0].title='mutated caller object';assert.notEqual(original.resolution.products[0].title,'mutated caller object');
  const tooBig=structuredClone(original.resolution);(tooBig as any).unknown='x'.repeat(1024*1024);assert.throws(()=>createSourceState(original.request,tooBig),/SOURCE_STATE_TOO_LARGE/);
});

test('research binding requires actual source and complete distinct catalog IDs, never variants as extra designs',async()=>{
  const s=await state(),scope={source_url:graph,source_type:'collection',product_type:'Oven Skirt',inventory_complete:true,products:s.resolution.products.map(p=>({id:p.id,url:p.url}))};
  assert.deepEqual(sourceIssues(s,input,{scope}),[]);
  assert.ok(sourceIssues(s,input,{scope:{...scope,products:[...scope.products.slice(0,3),{...scope.products[0],id:'variant-two',catalog_product_id:'1'}]}}).includes('NAMED_PRODUCT_TYPE_INVENTORY_INCOMPLETE'));
  assert.ok(sourceIssues(s,input,{scope:{...scope,products:[...scope.products,{id:'999',url:'https://pawfecthouse.com/products/unrelated'}]}}).includes('PRODUCT_OUTSIDE_VERIFIED_NAMED_SCOPE'));
  assert.ok(sourceIssues(s,input,{scope:{...scope,source_url:'https://pawfecthouse.com/products.json'}}).length);
  assert.ok(sourceIssues(s,input,{scope:{...scope,products:[null]}}).includes('INVALID_NAMED_RESEARCH_SCOPE'));
  assert.deepEqual(sourceIssues(null,input),['VERIFIED_NAMED_SOURCE_REQUIRED']);
  const raw=packet(graph),before=structuredClone(raw);const derived=assessForJob(raw,{...input,research:{scope}},s);assert.deepEqual(raw,before);assert.notEqual(derived.research_validation.status,'READY');
});
