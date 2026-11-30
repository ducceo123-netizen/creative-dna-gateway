import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from '../tools/creative-quality/sharp.ts';
import { hash, V2Error } from './core.ts';
import { writeStoredZip } from './delivery-zip.ts';
import type { OnepageJob } from './orchestrator.ts';
import { owner, canonical, setup, submitResearch, planFor } from './submission-optimization.fixture.ts';

type Fixture=Awaited<ReturnType<typeof setup>>;
const inputOf=(data:Awaited<ReturnType<typeof submitResearch>>)=>({research:data.r,inspections:data.inspections,references:data.references});
const content=(j:OnepageJob)=>{const {storageRevision,updatedAt,...rest}=j;return rest;};
const code=(expected:string)=>(error:any)=>error instanceof V2Error&&error.code===expected;
async function ready(compile=canonical){const f=await setup(':memory:',compile),data=await submitResearch(f),plan=planFor(f.read());await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);return {...f,data,plan};}
async function qc(f:Fixture,scope:string){
 const required=await f.orchestrator.getRuleOrEvidence(owner,f.id,'qc-requirements:'+scope);
 await f.orchestrator.submitQc(owner,f.id,f.rev(),{scope,inputHashes:required.inputHashes,method:'host_visual',observations:'Synthetic mechanics fixture; no actual creative review.',reviewedAt:new Date().toISOString(),findings:required.criteria.map((criterion:string)=>({criterion,outcome:'PASS',observation:'Synthetic receipt binding test only.'}))});
}
async function seedAsset(f:Fixture,all=false){
 const j=f.read(),assets:OnepageJob['assets']={};
 for(const spec of j.snapshot.packet.assets.filter((s:any)=>s.slot!=='ui_mapping_preview'&&(all||s.slot==='banner_desktop'))){
  const dimensions=/^(\d+)x(\d+)$/.exec(spec.size),width=dimensions?Number(dimensions[1]):96,height=dimensions?Number(dimensions[2]):96;
  const bytes=await sharp({create:{width,height,channels:3,background:'#456789'}}).webp().toBuffer(),a=f.store.putArtifact(owner,f.id,bytes,'image/webp');
  assets[spec.slot]={sha256:a.sha256,width,height,format:'webp',planHash:j.planHash!,contentRevision:j.contentRevision};
 }
 f.store.update(owner,f.id,f.rev(),current=>({...current,assets}));return assets;
}
// Storage fixture for retention checks, not an asserted real render or EO approval.
async function seedReviewedStorage(f:Fixture){
 await seedAsset(f,true);await qc(f,'research');await qc(f,'content');
 const bytes=await sharp({create:{width:80,height:80,channels:3,background:'#abcabc'}}).png().toBuffer(),image=f.store.putArtifact(owner,f.id,bytes,'image/png');
 const html='<!doctype html><p>Synthetic mechanics fixture</p>',css='p { color: black; }',htmlArtifact=f.store.putArtifact(owner,f.id,Buffer.from(html),'text/html'),cssArtifact=f.store.putArtifact(owner,f.id,Buffer.from(css),'text/css');
 const zip=writeStoredZip([{name:'synthetic-only.txt',bytes:Buffer.from('Not a deliverable or creative review.')}]),archive=f.store.putArtifact(owner,f.id,zip,'application/zip'),inputHash=hash('synthetic-render-input');
 f.store.update(owner,f.id,f.rev(),current=>{
  const j=current as OnepageJob;j.render={inputHash,contentRevision:j.contentRevision,html,css,boundHtmlHash:hash(html),desktop:{sha256:image.sha256,width:80,height:80},mobile:{sha256:image.sha256,width:80,height:80},htmlArtifact,cssArtifact,previewBundle:{...archive,inputHash,contentRevision:j.contentRevision,boundHtmlHash:hash(html)}};
  const inputHashes=[...new Set([j.planHash!,image.sha256,...Object.values(j.assets).map(a=>a.sha256),...j.inspections.map(i=>i.artifactHash)])].sort();
  j.qc.overall={scope:'overall',inputHashes,method:'host_visual',observations:'Synthetic storage retention, not an actual visual inspection.',reviewedAt:new Date().toISOString(),findings:Object.keys(j.snapshot.packet.hard_gates).map(criterion=>({criterion,outcome:'PASS',observation:'Synthetic binding only.'})),reviewer:owner,attestation:'HOST_OR_HUMAN_REPORTED_NOT_SERVER_VISION',snapshotHash:j.snapshot.hash};
  j.approvals=['content','final','package'].map(kind=>({kind:kind as 'content'|'final'|'package',inputHash:kind==='content'?j.planHash!:inputHash,reviewer:owner,approvedAt:new Date().toISOString()}));
  j.delivery={...archive,inputHash,contentRevision:j.contentRevision,manifest:{archiveSha256:archive.sha256}};j.state='COMPLETE';j.stepIndex=27;j.completed=[...j.snapshot.packet.execution,'OVERALL_QC','REVIEW','PACKAGE','COMPLETE'];return j;
 });
}

test('identical research and plan revalidate actual bytes and fresh canonical context, preserving exact reviewed state',async()=>{
 let compiles=0;const f=await ready(async i=>{compiles++;return canonical(i);});try{
  await seedReviewedStorage(f);let reads=0;const readHashes=new Set<string>();const get=f.store.getArtifact.bind(f.store);f.store.getArtifact=(...args)=>{reads++;readHashes.add(args[2]);return get(...args);};
  const before=f.read(),calls=compiles,result=await f.orchestrator.submitResearch(owner,f.id,f.rev(),inputOf(f.data));
  assert.equal(result.submission.status,'UNCHANGED');assert.equal(result.snapshotReplacedAtomically,false);assert.deepEqual(content(f.read()),content(before));assert.equal(f.rev(),before.storageRevision+1);assert.equal(compiles,calls+1);assert.ok(Object.values(before.assets).every(a=>readHashes.has(a.sha256)));assert.ok(readHashes.has(before.render.htmlArtifact.sha256)&&readHashes.has(before.render.cssArtifact.sha256)&&readHashes.has(before.delivery.sha256));
  const revision=f.rev(),readCount=reads,plan=await f.orchestrator.submitPlan(owner,f.id,revision,f.plan);
  assert.equal(('submission' in plan?plan.submission?.status:undefined),'UNCHANGED');assert.deepEqual(content(f.read()),content(before));assert.equal(f.rev(),revision+1);assert.equal(compiles,calls+2);assert.ok(reads>readCount);
 }finally{f.store.close();}
});
test('identical retries preserve blockers, incomplete stages and blocked QC instead of manufacturing progress',async()=>{
 const f=await ready();try{
  await qc(f,'content');f.store.update(owner,f.id,f.rev(),current=>{current.state='BLOCKED';current.blockers=['ACTUAL_REVIEW_REQUIRED'];current.qc.content.findings[0].outcome='BLOCKED';return current;});
  const before=f.read();await f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan);assert.deepEqual(content(f.read()),content(before));
 }finally{f.store.close();}
});
test('stale revision, foreign owner and cancellation reject before fresh compile or reuse',async()=>{
 let compiles=0;const f=await ready(async i=>{compiles++;return canonical(i);});try{
  const calls=compiles;await assert.rejects(f.orchestrator.submitPlan(owner,f.id,0,f.plan),code('STALE_REVISION'));await assert.rejects(f.orchestrator.submitResearch('other',f.id,f.rev(),inputOf(f.data)),code('NOT_FOUND'));assert.equal(compiles,calls);
  await f.orchestrator.revise(owner,f.id,f.rev(),{scope:'cancel',reason:'Synthetic cancellation test.'});const before=f.read();await assert.rejects(f.orchestrator.submitResearch(owner,f.id,f.rev(),inputOf(f.data)),code('CANCELLED'));await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan),code('CANCELLED'));assert.deepEqual(f.read(),before);assert.equal(compiles,calls);
 }finally{f.store.close();}
});
test('missing source, reference or retained asset bytes cannot receive unchanged success',async()=>{
 for(const target of ['source','reference','asset'] as const){const f=await ready();try{
  const assets=await seedAsset(f);let missing=target==='asset'?assets.banner_desktop.sha256:f.data.asset.sha256;
  if(target==='reference'){
   const bytes=await sharp({create:{width:30,height:30,channels:3,background:'#123123'}}).png().toBuffer(),reference=f.store.putArtifact(owner,f.id,bytes,'image/png');missing=reference.sha256;
   f.data.references.push({id:'inspected-clipo',kind:'clipo',status:'inspected',sourceUrl:'https://example.com/reference',artifactHash:missing,observations:'Synthetic image reference.',permission:'synthetic fixture',observedAt:new Date().toISOString()} as any);
   await f.orchestrator.submitResearch(owner,f.id,f.rev(),inputOf(f.data));await f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan);
  }
  const get=f.store.getArtifact.bind(f.store);f.store.getArtifact=(o,id,h)=>{if(h===missing)throw new V2Error('ARTIFACT_NOT_FOUND','Synthetic missing bytes.',404);return get(o,id,h);};const before=f.read();
  await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan),code('ARTIFACT_NOT_FOUND'));assert.deepEqual(f.read(),before);await assert.rejects(f.orchestrator.submitResearch(owner,f.id,f.rev(),inputOf(f.data)),code('ARTIFACT_NOT_FOUND'));assert.deepEqual(f.read(),before);
 }finally{f.store.close();}}
});
test('corrupt bytes and stale asset, QC or approval bindings reject unchanged retries',async()=>{
 for(const target of ['bytes','asset','qc','approval'] as const){const f=await ready();try{
  const assets=await seedAsset(f);await qc(f,'content');
  if(target==='bytes'){const get=f.store.getArtifact.bind(f.store);f.store.getArtifact=(o,id,h)=>h===assets.banner_desktop.sha256?Buffer.from('corrupt'):get(o,id,h);}
  else f.store.update(owner,f.id,f.rev(),current=>{if(target==='asset')current.assets.banner_desktop.contentRevision--;if(target==='qc')current.qc.content.snapshotHash=hash('old snapshot');if(target==='approval')current.approvals=[{kind:'content',inputHash:hash('old plan'),reviewer:owner,approvedAt:new Date().toISOString()}];return current;});
  const before=f.read();await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan),code('STALE_SUBMISSION_OUTPUT'));assert.deepEqual(f.read(),before);
 }finally{f.store.close();}}
});
test('fresh canonical change blocks plan reuse; explicit research refresh invalidates every downstream receipt',async()=>{
 let changed=false;const f=await ready(async i=>{const p=await canonical(i);if(changed)p.creative_quality_contract.revision='synthetic:changed';return p;});try{
  await seedAsset(f);await qc(f,'content');const before=f.read();changed=true;await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan),code('PLAN_CANONICAL_DRIFT'));assert.deepEqual(f.read(),before);
  const result=await f.orchestrator.submitResearch(owner,f.id,f.rev(),inputOf(f.data));assert.equal(result.submission.status,'REPLACED');assert.equal(f.read().contentRevision,before.contentRevision+1);assert.notEqual(f.read().snapshot.hash,before.snapshot.hash);assert.equal(f.read().plan,undefined);assert.deepEqual(f.read().assets,{});assert.deepEqual(f.read().qc,{});assert.deepEqual(f.read().approvals,[]);
 }finally{f.store.close();}
});
test('changed inspection timestamps are real research changes, never stripped for no-op equality',async()=>{
 const f=await ready();try{
  await seedAsset(f);const before=f.read(),data=inputOf(f.data);data.inspections=structuredClone(data.inspections);data.inspections[0].inspectedAt=new Date(Date.parse(data.inspections[0].inspectedAt)-1000).toISOString();
  const result=await f.orchestrator.submitResearch(owner,f.id,f.rev(),data);assert.equal(result.submission.status,'REPLACED');assert.equal(f.read().contentRevision,before.contentRevision+1);assert.deepEqual(f.read().assets,{});
 }finally{f.store.close();}
});
test('allocation and copy changes invalidate all assets and approvals without proven cross-slot independence',async()=>{
 for(const change of ['copy','allocation'] as const){const f=await ready();try{
  await seedAsset(f);await qc(f,'research');await qc(f,'content');const before=f.read(),plan=structuredClone(f.plan);if(change==='copy')plan.copy.title_01='Changed supported synthetic title';else plan.allocation.banner_desktop.containsHumans=true;
  await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);const after=f.read();assert.equal(after.contentRevision,before.contentRevision+1);assert.notEqual(after.planHash,before.planHash);assert.deepEqual(after.assets,{});assert.deepEqual(Object.keys(after.qc),['research']);assert.deepEqual(after.approvals,[]);assert.equal(after.render,undefined);assert.equal(after.delivery,undefined);
 }finally{f.store.close();}}
});
test('concurrent mutation during fresh compile wins CAS and cannot be overwritten by unchanged success',async()=>{
 let release!:()=>void,entered!:()=>void,hold=false,waiting=new Promise<void>(resolve=>{entered=resolve;});
 const f=await ready(async i=>{if(hold){entered();await new Promise<void>(resolve=>{release=resolve;});}return canonical(i);});try{
  for(const operation of ['plan','research'] as const){waiting=new Promise<void>(resolve=>{entered=resolve;});hold=true;const promise=operation==='plan'?f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan):f.orchestrator.submitResearch(owner,f.id,f.rev(),inputOf(f.data));await waiting;
   f.store.update(owner,f.id,f.rev(),current=>({...current,state:'BLOCKED',blockers:['CONCURRENT_OWNER_CHANGE']}));const winner=f.read();hold=false;release();await assert.rejects(promise,code('STALE_REVISION'));assert.deepEqual(f.read(),winner);
  }
 }finally{f.store.close();}
});
test('expiry during fresh compile is enforced by the final owner-scoped CAS',async t=>{
 let expire=false;const actualNow=Date.now,f=await ready(async i=>{const p=await canonical(i);if(expire)t.mock.method(Date,'now',()=>actualNow()+8*86400_000);return p;});try{expire=true;await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan),code('NOT_FOUND'));}finally{t.mock.restoreAll();f.store.close();}
});

test('a missing preview or delivery artifact blocks reuse without deleting any retained review',async()=>{
 for(const target of ['desktop','htmlArtifact','cssArtifact','previewBundle','delivery'] as const){const f=await ready();try{
  await seedReviewedStorage(f);const before=f.read(),missing=target==='delivery'?before.delivery.sha256:before.render[target].sha256,get=f.store.getArtifact.bind(f.store);
  f.store.getArtifact=(o,id,h)=>{if(h===missing)throw new V2Error('ARTIFACT_NOT_FOUND','Synthetic missing retained output.',404);return get(o,id,h);};
  await assert.rejects(f.orchestrator.submitResearch(owner,f.id,f.rev(),inputOf(f.data)),code('ARTIFACT_NOT_FOUND'));assert.deepEqual(f.read(),before);
 }finally{f.store.close();}}
});

test('same-hash metadata cannot turn a CRC-invalid retained ZIP into unchanged success',async()=>{
 const f=await ready();try{
  await seedReviewedStorage(f);const before=f.read(),zip=Buffer.from(f.store.getArtifact(owner,f.id,before.render.previewBundle.sha256));zip[30+'synthetic-only.txt'.length]^=1;
  const corrupt=f.store.putArtifact(owner,f.id,zip,'application/zip');f.store.update(owner,f.id,f.rev(),current=>{current.render.previewBundle={...current.render.previewBundle,...corrupt};return current;});const bound=f.read();
  await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),f.plan),/CRC/);assert.deepEqual(f.read(),bound);
 }finally{f.store.close();}
});
