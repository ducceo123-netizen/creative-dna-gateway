import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from '../tools/creative-quality/sharp.ts';
import { OnepageOrchestrator, type OnepageJob } from './orchestrator.ts';
import { SqliteStore } from './store.ts';
import { V2Error, hash } from './core.ts';
import { contentHash, OBSERVED_EXECUTION } from './rules.ts';
import { compileForJob, validateCompileInput, CANONICAL_COMPILER_URL } from './compiler.ts';
import { createOnepageNamedProductSourceResolver } from './source-catalog.ts';
import { owner, baselineCommit, canonical, setup, submitResearch, research, planFor } from './submission-optimization.fixture.ts';
import type { ExecutionMode } from './execution-policy.ts';

type Fixture=Awaited<ReturnType<typeof setup>>;
const base={brand:'pawfecthouse',brief:'Synthetic continuation test only.',sourceUrl:'https://pawfecthouse.com/products/synthetic-case',sourceType:'product',idempotencyKey:'continuation',capabilities:{artifactTransfer:true,imageInspection:true,videoPlayback:false}};
const code=(expected:string)=>(error:any)=>error instanceof V2Error&&error.code===expected;
async function qc(f:Fixture,scope:string){
 const required=await f.orchestrator.getRuleOrEvidence(owner,f.id,'qc-requirements:'+scope);
 return f.orchestrator.submitQc(owner,f.id,f.rev(),{scope,inputHashes:required.inputHashes,method:'host_visual',observations:'Synthetic mechanics only; no actual semantic review.',reviewedAt:new Date().toISOString(),findings:required.criteria.map((criterion:string)=>({criterion,outcome:'PASS',observation:'Synthetic binding fixture only.'}))});
}
async function group(f:Fixture){await f.orchestrator.getStageContext(owner,f.id);return f.orchestrator.advance(owner,f.id,f.rev());}
async function prepared(mode:ExecutionMode){const f=await setup(':memory:',canonical,{...base,executionMode:mode}),data=await submitResearch(f);await qc(f,'research');return {...f,data};}
async function assertNoMaterials(f:Fixture){
 const before=f.read(),calls=[()=>f.orchestrator.submitAsset(owner,f.id,f.rev(),{slot:'banner_desktop',sha256:'0'.repeat(64)}),()=>f.orchestrator.render(owner,f.id,f.rev()),()=>f.orchestrator.package(owner,f.id,f.rev(),{productLineName:'Synthetic',productSlug:'synthetic'}),()=>f.orchestrator.approve(owner,f.id,f.rev(),{kind:'final',expectedHash:'0'.repeat(64)})];
 for(const call of calls)await assert.rejects(call(),code('OUTSIDE_REQUESTED_SCOPE'));
 assert.deepEqual(f.read(),before);assert.deepEqual(before.assets,{});assert.equal(before.render,undefined);assert.equal(before.delivery,undefined);
}

test('research_only completes the exact research boundary without requesting continuation or permitting materials',async()=>{
 const f=await prepared('research_only');try{
  await group(f);const result=await group(f),boundary=OBSERVED_EXECUTION.indexOf('VALIDATE_RESEARCH_BEFORE_CONTENT')+1;
  assert.equal(result.continuation.status,'REQUESTED_SCOPE_COMPLETE');assert.equal(result.continuation.requiresUserAction,false);assert.equal(result.continuation.backgroundWorker,false);assert.deepEqual(result.completedSteps,OBSERVED_EXECUTION.slice(0,boundary));assert.equal(result.stage,OBSERVED_EXECUTION[boundary]);assert.notEqual(result.state,'COMPLETE');
  const before=f.read();await f.orchestrator.advance(owner,f.id,f.rev());assert.deepEqual(f.read(),before);await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),planFor(f.read())),code('OUTSIDE_REQUESTED_SCOPE'));await assertNoMaterials(f);
 }finally{f.store.close();}
});

test('content_only passes research and references, completes content map, and cannot enter allocation or materials',async()=>{
 const f=await prepared('content_only');try{
  const plan=planFor(f.read());await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);await qc(f,'content');await group(f);await group(f);await group(f);const result=await group(f),boundary=OBSERVED_EXECUTION.indexOf('BUILD_CONTENT_MAP')+1;
  assert.equal(result.continuation.status,'REQUESTED_SCOPE_COMPLETE');assert.deepEqual(result.completedSteps,OBSERVED_EXECUTION.slice(0,boundary));assert.equal(result.stage,'BUILD_ASSET_MANIFEST');assert.equal(result.continuation.requiresUserAction,false);assert.equal(result.approvals.length,0);await assertNoMaterials(f);
 }finally{f.store.close();}
});

test('review_first remains an explicit content approval gate; approval enables the canonical allocation step',async()=>{
 const f=await prepared('review_first');try{
  assert.equal(f.read().input.contentReviewRequired,true);await f.orchestrator.submitPlan(owner,f.id,f.rev(),planFor(f.read()));await qc(f,'content');await group(f);await group(f);await group(f);let result=await group(f);
  assert.equal(result.continuation.status,'APPROVAL_REQUIRED');assert.equal(result.continuation.requiresUserAction,true);assert.ok(result.blockers.includes('EXPLICIT_CONTENT_APPROVAL_REQUIRED'));assert.equal(result.completedSteps.includes('BUILD_CONTENT_MAP'),false);
  await assert.rejects(f.orchestrator.submitAsset(owner,f.id,f.rev(),{slot:'banner_desktop',sha256:'0'.repeat(64)}),code('CONTENT_REVIEW_REQUIRED'));
  await f.orchestrator.approve(owner,f.id,f.rev(),{kind:'content',expectedHash:f.read().planHash!});result=await f.orchestrator.advance(owner,f.id,f.rev());assert.ok(result.completedSteps.includes('BUILD_CONTENT_MAP'));assert.equal(result.approvals.length,1);assert.equal(result.continuation.requiresUserAction,false);assert.deepEqual(f.read().input.lockedCopy,f.read().plan!.copy);
 }finally{f.store.close();}
});

test('full_outcome crosses internal research/content boundaries with executable continuation and no member continue turn',async()=>{
 const f=await prepared('full_outcome');try{
  let state=await f.orchestrator.state(owner,f.id);assert.equal(state.continuation.status,'LOAD_CONTEXT');assert.equal(('nextTool' in state.continuation?state.continuation.nextTool?.name:undefined),'onepage_get_stage_context');assert.equal(state.continuation.requiresUserAction,false);assert.equal(state.continuation.backgroundWorker,false);
  await f.orchestrator.submitPlan(owner,f.id,f.rev(),planFor(f.read()));await qc(f,'content');for(let i=0;i<5;i++){state=await group(f);assert.notEqual(state.continuation.status,'REQUESTED_SCOPE_COMPLETE');assert.equal(state.continuation.requiresUserAction,false);assert.equal(state.continuation.backgroundWorker,false);}
  assert.ok(state.completedSteps.includes('ALLOCATE_PRODUCTS_VARIANTS_CAST_TO_ASSETS'));state=await group(f);assert.equal(state.stage,'GENERATE_SLOT_BY_SLOT');assert.equal(state.continuation.status,'CONTINUE_AUTHORIZED_WORK');assert.match(state.nextAction,/submit it, then advance/);assert.match(state.nextAction,/Continue within scope/);assert.equal(state.continuation.backgroundWorker,false);assert.equal('instruction' in state.continuation,false);assert.ok(state.blockers.some(value=>value.startsWith('MISSING_CURRENT_ASSET:')));assert.equal(state.approvals.length,0);
  await assert.rejects(f.orchestrator.approve(owner,f.id,f.rev(),{kind:'final',expectedHash:'0'.repeat(64)}),code('STALE_APPROVAL'));
 }finally{f.store.close();}
});

type SourceMode='resolved'|'partial'|'retryable'|'blocked';
async function sourceFixture(initialSourceMode:SourceMode='resolved'){
 let sourceMode=initialSourceMode;
 const graph='https://pawfecthouse.com/api/2026-10/graphql.json',input={brand:'pawfecthouse' as const,product_line:'Travel Case',source_type:'auto' as const};
 const raw=await canonical({brand:'pawfecthouse',source_url:graph,source_type:'collection'});raw.dynamic_job.source_url=graph;raw.hard_gates.content_approval='AUTO_CONTINUE_NO_INTERMEDIATE_CONTENT_SIGNOFF';
 let title='Synthetic Case',calls=0,canonicalDrift=false,assessmentDrift=false;
 const resolver=createOnepageNamedProductSourceResolver({requestStartIntervalMs:0});
 const partial=await createOnepageNamedProductSourceResolver({requestStartIntervalMs:0,preferStorefront:false})(input,async url=>Response.json({products:new URL(String(url)).searchParams.get('page')==='1'?[{id:1,title:'Synthetic long product title to exercise the explicit bounded public catalog continuation fixture.',handle:'synthetic-case',product_type:'Travel Case'}]:[]}),{maxTotalBytes:100,concurrency:1});
 const fetcher:typeof fetch=async(url,init)=>String(url)===CANONICAL_COMPILER_URL?Response.json({...raw,dynamic_job:{...raw.dynamic_job,source_url:JSON.parse(String(init?.body)).source_url},...(canonicalDrift?{new_canonical_requirement:'Synthetic exact drift marker'}:{})}):Response.json({data:{products:{nodes:[{id:'gid://shopify/Product/1',title,handle:'synthetic-case',productType:'Travel Case'}],pageInfo:{hasNextPage:false,endCursor:null}}}});
 const store=new SqliteStore(':memory:'),orchestrator=new OnepageOrchestrator({store,artifacts:{get:(...a)=>store.getArtifact(...a),put:(...a)=>store.putArtifact(...a)},baselineCommit,compile:async()=>{throw Error('LEGACY_COMPILER_MUST_NOT_RUN');},compileJob:async(value,previousSource)=>{
  calls++;const compiled=await compileForJob(validateCompileInput(value),{previousSource,fetcher,resolveSource:async request=>{const r=sourceMode==='resolved'?await resolver(request,fetcher):structuredClone(partial);if(sourceMode==='retryable'||sourceMode==='blocked'){r.status='BLOCKED';r.retryable=sourceMode==='retryable';r.retry_after_ms=1000;r.issues=['SYNTHETIC_SOURCE_BLOCKER'];r.recovery={action:'RETRY_CATALOG_SCAN',note:'Synthetic offline source recovery test.'};}r.evidence.observed_at=new Date(Date.now()-calls*1000).toISOString();return r;}});
  if(assessmentDrift)compiled.assessment.readiness.new_requirement='Synthetic derived requirement';return compiled;
 }});
 const {sourceUrl,...nameInput}=base,id=(await orchestrator.start(owner,{...nameInput,productLine:input.product_line,sourceType:'auto'})).jobId,read=()=>store.read(owner,id) as OnepageJob,rev=()=>read().storageRevision;
 const f={store,orchestrator,id,read,rev,storageCalls:[] as string[],pending:()=>0};
 const r=research();r.scope={...r.scope,source_url:graph,source_type:'collection',product_type:'Travel Case',products:[{id:'1',url:sourceUrl,variant:'selected'}]};r.sources[0].product_ids=['1'];r.sources[0].product_versions={'1':'selected'};r.claims.forEach((c:any)=>{c.product_ids=['1'];c.scope='collection';});r.analysis.content_plan.details.anchor_product_id='1';r.analysis.content_plan.collection={discovered_product_count:1,enumeration_note:'Synthetic full public single-product fixture; not a real catalog observation.',exceptions:'No invented product findings.',shared_claim_ids:r.claims.map((c:any)=>c.id)};r.pinterest_research.scope.source_url=graph;r.reddit_research.scope.source_url=graph;
 const image=await sharp({create:{width:80,height:80,channels:3,background:'#445566'}}).png().toBuffer(),receipt=store.putArtifact(owner,id,image,'image/png');
 const data={research:r,inspections:[{id:'i1',sourceId:'s1',itemId:'art1',artifactHash:receipt.sha256,method:'host_pixels',observations:'Synthetic actual byte validation, no creative claim.',inspectedAt:new Date().toISOString()}],references:[{id:'clipo',kind:'clipo',status:'unavailable',observations:'Synthetic unavailable.',permission:'not accessed',observedAt:new Date().toISOString()},{id:'human',kind:'human_realism',status:'not_applicable',observations:'Synthetic no-human fixture.',permission:'not accessed',observedAt:new Date().toISOString()}]};
 return {...f,raw,data,calls:()=>calls,changeTitle:()=>{title='Changed exact catalog title';},changeCanonical:()=>{canonicalDrift=true;},changeAssessment:()=>{assessmentDrift=true;},setSourceMode:(mode:SourceMode)=>{sourceMode=mode;}};
}

test('server source and derived assessment persist separately; exact scope re-observation preserves approved content with fresh receipt',async()=>{
 const f=await sourceFixture();try{
  const started=f.read(),rawHash=contentHash(f.raw);assert.equal(started.snapshot.hash,rawHash);assert.deepEqual(started.snapshot.packet,f.raw);assert.equal(started.source!.resolution.source_verified_by_server,true);assert.equal(started.source!.resolution.pixels_inspected,false);
  await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);const plan=planFor(f.read());Object.values(plan.allocation).forEach(a=>a.productId='1');await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);await qc(f,'content');await f.orchestrator.approve(owner,f.id,f.rev(),{kind:'content',expectedHash:f.read().planHash!});
  const before=f.read(),calls=f.calls(),result=await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data),after=f.read();assert.equal(result.submission.status,'UNCHANGED');assert.equal(f.calls(),calls+1);assert.notEqual(after.source!.hash,before.source!.hash);assert.equal(after.source!.scopeHash,before.source!.scopeHash);assert.equal(after.assessment!.sourceHash,after.source!.hash);assert.equal(after.contentRevision,before.contentRevision);assert.deepEqual(after.qc,before.qc);assert.deepEqual(after.approvals,before.approvals);assert.deepEqual(after.plan,before.plan);assert.deepEqual(after.snapshot.packet,f.raw);assert.equal(after.snapshot.hash,rawHash);
  assert.deepEqual(await f.orchestrator.getRuleOrEvidence(owner,f.id,'job:source'),after.source);assert.deepEqual(await f.orchestrator.getRuleOrEvidence(owner,f.id,'job:assessment'),after.assessment);
  const context=await f.orchestrator.getStageContext(owner,f.id);assert.equal(context.derivedAssessment?.sourceScopeHash,after.source!.scopeHash);assert.equal(context.derivedAssessment?.canonicalHash,rawHash);assert.equal(context.approvalPolicy.finalAndPackageApprovalRequired,true);
 }finally{f.store.close();}
});

test('fresh canonical, complete source scope and derived assessment changes each prevent plan reuse and force research invalidation',async()=>{
 for(const drift of ['canonical','scope','assessment'] as const){const f=await sourceFixture();try{
  await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);const plan=planFor(f.read());Object.values(plan.allocation).forEach(a=>a.productId='1');await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);await qc(f,'content');const before=f.read();
  if(drift==='canonical')f.changeCanonical();else if(drift==='scope')f.changeTitle();else f.changeAssessment();
  await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),plan),code('PLAN_CANONICAL_DRIFT'));assert.deepEqual(f.read(),before);const result=await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);assert.equal(result.submission.status,'REPLACED');assert.equal(f.read().contentRevision,before.contentRevision+1);assert.equal(f.read().plan,undefined);assert.deepEqual(f.read().qc,{});assert.deepEqual(f.read().approvals,[]);
 }finally{f.store.close();}}
});

test('tampered persisted assessment or source binding cannot authorize current state or an unchanged submission',async()=>{
 for(const target of ['assessment','source'] as const){const f=await sourceFixture();try{
  await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);f.store.update(owner,f.id,f.rev(),current=>{if(target==='assessment')current.assessment.canonicalHash=hash('stale canonical');else current.source.scopeHash=hash('stale scope');return current;});
  await assert.rejects(f.orchestrator.state(owner,f.id),target==='assessment'?code('STALE_DERIVED_ASSESSMENT'):/INVALID_VERIFIED_SOURCE/);const before=f.read();await assert.rejects(f.orchestrator.getStageContext(owner,f.id));assert.deepEqual(f.read(),before);await assert.rejects(f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data));assert.deepEqual(f.read(),before);
 }finally{f.store.close();}}
});


test('an unfinished server source scan continues through onepage_advance using its persisted cursor, without a member continue turn',async()=>{
 const f=await sourceFixture('partial');try{
  const initial=await f.orchestrator.state(owner,f.id);assert.equal(initial.sourceResolution?.status,'IN_PROGRESS');assert.equal(initial.continuation.status,'CONTINUE_SOURCE_READ');assert.equal(initial.continuation.requiresUserAction,false);assert.equal(initial.continuation.backgroundWorker,false);assert.ok('nextTool' in initial.continuation);assert.deepEqual(initial.continuation.nextTool,{name:'onepage_advance',arguments:{jobId:f.id,revision:f.rev()}});
  f.setSourceMode('resolved');const result=await f.orchestrator.advance(owner,f.id,f.rev());assert.equal(result.sourceResolution?.status,'RESOLVED');assert.equal(result.continuation.status,'LOAD_CONTEXT');assert.equal(result.continuation.requiresUserAction,false);assert.equal(result.sourceResolution?.pixelsInspected,false);assert.deepEqual(f.read().assets,{});assert.equal(f.read().research,undefined);
 }finally{f.store.close();}
});

test('research revision clears derived readiness as well as evidence and downstream work',async()=>{
 const f=await sourceFixture();try{
  await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);assert.ok(['READY','READY_WITH_LIMITATIONS'].includes(f.read().assessment!.research_validation.status));const source=f.read().source,packet=f.read().snapshot.packet;
  await f.orchestrator.revise(owner,f.id,f.rev(),{scope:'research',reason:'Synthetic owner-requested research correction.'});
  const assessment=await f.orchestrator.getRuleOrEvidence(owner,f.id,'job:assessment');assert.equal(assessment.research_validation.status,'AWAITING_RESEARCH');assert.equal(f.read().research,undefined);assert.deepEqual(f.read().source,source);assert.deepEqual(f.read().snapshot.packet,packet);
  await group(f);const context=await f.orchestrator.getStageContext(owner,f.id);assert.equal(context.researchHash,null);assert.equal(context.derivedAssessment?.research_validation?.status,'AWAITING_RESEARCH');assert.deepEqual(f.read().qc,{});assert.deepEqual(f.read().approvals,[]);
 }finally{f.store.close();}
});


test('an unfinished source with saved research resumes without re-asking or discarding the submitted evidence',async()=>{
 const f=await sourceFixture('partial');try{
  await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);const before=f.read();assert.equal(before.source!.resolution.status,'IN_PROGRESS');assert.ok(before.assessment!.source_issues.includes('NAMED_SOURCE_IN_PROGRESS'));assert.deepEqual(before.research,f.data.research);
  f.setSourceMode('resolved');const result=await f.orchestrator.advance(owner,f.id,f.rev()),after=f.read();assert.equal(result.sourceResolution?.status,'RESOLVED');assert.equal(result.continuation.requiresUserAction,false);assert.deepEqual(after.research,before.research);assert.deepEqual(after.inspections,before.inspections);assert.deepEqual(after.references,before.references);assert.equal(after.researchHash,before.researchHash);assert.equal(after.contentRevision,before.contentRevision+1);assert.deepEqual(after.qc,{});assert.deepEqual(after.approvals,[]);assert.equal(after.plan,undefined);assert.deepEqual(after.assessment!.source_issues,[]);
 }finally{f.store.close();}
});

test('retryable source recovery is bounded to three attempts, then fails without another resolver call',async()=>{
 const f=await sourceFixture('retryable');try{
  for(let i=0;i<3;i++){const state=await f.orchestrator.state(owner,f.id);assert.equal(state.continuation.status,'RETRY_SOURCE_READ');assert.equal(state.continuation.requiresUserAction,false);assert.ok('retryAfterSeconds' in state.continuation);assert.equal(state.continuation.retryAfterSeconds,1);await f.orchestrator.advance(owner,f.id,f.rev());assert.equal(f.read().sourceRetryCount,i+1);}
  const exhausted=await f.orchestrator.state(owner,f.id),calls=f.calls(),before=f.read();assert.equal(exhausted.continuation.status,'SOURCE_BLOCKED');await assert.rejects(f.orchestrator.advance(owner,f.id,f.rev()),code('SOURCE_RETRY_LIMIT'));assert.equal(f.calls(),calls);assert.deepEqual(f.read(),before);
 }finally{f.store.close();}
});

test('a nonretryable source blocker does not auto-retry, while successful retry resets the bounded counter',async()=>{
 const blocked=await sourceFixture('blocked');try{const calls=blocked.calls();assert.equal((await blocked.orchestrator.state(owner,blocked.id)).continuation.status,'SOURCE_BLOCKED');await assert.rejects(blocked.orchestrator.advance(owner,blocked.id,blocked.rev()),code('SOURCE_RETRY_LIMIT'));assert.equal(blocked.calls(),calls);}finally{blocked.store.close();}
 const retry=await sourceFixture('retryable');try{await retry.orchestrator.advance(owner,retry.id,retry.rev());assert.equal(retry.read().sourceRetryCount,1);retry.setSourceMode('resolved');const result=await retry.orchestrator.advance(owner,retry.id,retry.rev());assert.equal(result.sourceResolution?.status,'RESOLVED');assert.equal(retry.read().sourceRetryCount,0);}finally{retry.store.close();}
});

/** Synthetic persisted review boundary solely for fail-closed packaging tests.
 * These records are not real visual review, do not render, and cannot form a ZIP:
 * no assets are populated. The only valid next boundary is MISSING_ASSET. */
async function atSyntheticPackageBoundary(f:Awaited<ReturnType<typeof sourceFixture>>,invalidCopy=false){
 await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);const plan=planFor(f.read());Object.values(plan.allocation).forEach(a=>a.productId='1');await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);
 const image=f.data.inspections[0].artifactHash,inputHash=hash('synthetic-packaging-guard-input');
 f.store.update(owner,f.id,f.rev(),current=>{
  const j=current as OnepageJob;
  if(invalidCopy){delete j.plan!.copy.title_01;j.planHash=hash(j.plan);}
  j.render={inputHash,contentRevision:j.contentRevision,desktop:{sha256:image},mobile:{sha256:image}};
  j.qc.overall={scope:'overall',inputHashes:[...new Set([j.planHash!,image])].sort(),method:'host_visual',observations:'Synthetic persisted boundary for deterministic rejection tests; no real creative review.',reviewedAt:new Date().toISOString(),findings:Object.keys(j.snapshot.packet.hard_gates).map(criterion=>({criterion,outcome:'PASS',observation:'Synthetic authorization binding fixture only.'})),reviewer:'synthetic:guard-fixture',attestation:'HOST_OR_HUMAN_REPORTED_NOT_SERVER_VISION',snapshotHash:j.snapshot.hash};
  j.approvals=['final','package'].map(kind=>({kind:kind as 'final'|'package',inputHash,reviewer:'synthetic:guard-fixture',approvedAt:new Date().toISOString()}));
  j.completed=[...j.snapshot.packet.execution,'OVERALL_QC','REVIEW'];j.stepIndex=j.completed.length;j.state='READY';j.blockers=[];return j;
 });
 await f.orchestrator.getStageContext(owner,f.id);
}

for(const drift of ['source','assessment','research'] as const)test('packaging rejects '+drift+' drift before any artifact write',async()=>{
 const f=await sourceFixture();try{
  await atSyntheticPackageBoundary(f,drift==='research');
  if(drift==='source')f.changeTitle();else if(drift==='assessment')f.changeAssessment();
  let writes=0;const put=f.store.putArtifact.bind(f.store);f.store.putArtifact=(...args)=>{writes++;return put(...args);};const before=f.read(),calls=f.calls();
  await assert.rejects(f.orchestrator.package(owner,f.id,f.rev(),{productLineName:'Synthetic',productSlug:'synthetic'}),code('PACKAGE_'+drift.toUpperCase()+'_DRIFT'));
  assert.equal(f.calls(),calls+1);assert.equal(writes,0);assert.deepEqual(f.read(),before);assert.equal(f.read().delivery,undefined);
 }finally{f.store.close();}
});

test('a valid separately submitted plan passes fresh assessment guards and reaches the actual missing-asset boundary',async()=>{
 const f=await sourceFixture();try{
  await atSyntheticPackageBoundary(f);assert.equal(f.read().research!.analysis.content_plan.ui_copy,undefined);assert.equal(f.read().assessment!.content_plan_assessment.status,'READY_FOR_HOST_REVIEW');
  let writes=0;const put=f.store.putArtifact.bind(f.store);f.store.putArtifact=(...args)=>{writes++;return put(...args);};const before=f.read();
  await assert.rejects(f.orchestrator.package(owner,f.id,f.rev(),{productLineName:'Synthetic',productSlug:'synthetic'}),code('MISSING_ASSET'));
  assert.equal(writes,0);assert.deepEqual(f.read(),before);assert.equal(f.read().delivery,undefined);
 }finally{f.store.close();}
});
