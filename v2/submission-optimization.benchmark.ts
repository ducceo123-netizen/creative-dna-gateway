/** Local deterministic submission benchmark. No model, network, rendering or EO claim. */
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import sharp from '../tools/creative-quality/sharp.ts';
import { owner, canonical, setup, submitResearch, planFor } from './submission-optimization.fixture.ts';

const iterations=8;
let compiles=0;
const f=await setup(':memory:',async input=>{compiles++;return canonical(input);});
try{
 const data=await submitResearch(f),plan=planFor(f.read());await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);
 const j=f.read(),spec=j.snapshot.packet.assets.find((s:any)=>s.slot==='banner_desktop'),[width,height]=spec.size.split('x').map(Number);
 const bytes=await sharp({create:{width,height,channels:3,background:'#456789'}}).webp().toBuffer(),artifact=f.store.putArtifact(owner,f.id,bytes,'image/webp');
 f.store.update(owner,f.id,f.rev(),current=>({...current,assets:{banner_desktop:{sha256:artifact.sha256,width,height,format:'webp',planHash:current.planHash,contentRevision:current.contentRevision}}}));
 const before=f.read(),compileStart=compiles;let artifactReads=0;
 const originalGet=f.store.getArtifact.bind(f.store);f.store.getArtifact=(...args)=>{artifactReads++;return originalGet(...args);};
 const records:Array<{operation:string;milliseconds:number;contentRevision:number;storageRevision:number;assetHash:string}>=[];
 for(let i=0;i<iterations;i++)for(const operation of ['research','plan']){
  const started=performance.now();
  const result=operation==='research'?await f.orchestrator.submitResearch(owner,f.id,f.rev(),{research:data.r,inspections:data.inspections,references:data.references}):await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);
  const elapsed=performance.now()-started,current=f.read();assert.equal(('submission' in result?result.submission?.status:undefined),'UNCHANGED');assert.equal(current.contentRevision,before.contentRevision);assert.deepEqual(current.assets,before.assets);
  records.push({operation,milliseconds:Number(elapsed.toFixed(3)),contentRevision:current.contentRevision,storageRevision:current.storageRevision,assetHash:current.assets.banner_desktop.sha256});
 }
 assert.equal(compiles-compileStart,iterations*2);assert.equal(f.rev()-before.storageRevision,iterations*2);
 const summary=Object.fromEntries(['research','plan'].map(operation=>{const values=records.filter(r=>r.operation===operation).map(r=>r.milliseconds).sort((a,b)=>a-b);return [operation,{count:values.length,minMs:values[0],medianMs:values[Math.floor(values.length/2)],maxMs:values.at(-1)}];}));
 console.log(JSON.stringify({schemaVersion:'uid.v2.submission-reuse-benchmark/1',status:'PASS',observedAt:new Date().toISOString(),environment:{node:process.version,platform:process.platform,architecture:process.arch},fixture:'synthetic GTK with one actual canonical-size WebP asset and real SQLite storage',iterations,checks:{freshCanonicalCompiles:compiles-compileStart,artifactReads,atomicStorageRevisions:f.rev()-before.storageRevision,contentRevisionUnchanged:f.read().contentRevision===before.contentRevision,exactAssetReceiptPreserved:true},summary,records,limitations:['Local deterministic validation timings only; not a before/after latency comparison.','Every successful no-op still performs a fresh compile, reads authorized evidence/output bytes and commits CAS audit history.','No rendering, generation, GPT run, token usage, cost, creative quality or EO outcome was measured.','Changed research, allocation, copy or canonical packets still invalidate downstream work; no selective asset dependency reuse is claimed.']},null,2));
}finally{f.store.close();}
