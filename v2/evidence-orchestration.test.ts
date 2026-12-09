import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from '../tools/creative-quality/sharp.ts';
import { OnepageOrchestrator, type ArtifactStore } from './orchestrator.ts';
import { createEvidenceVerification, type EvidenceVerification } from './evidence-verification.ts';
import { V2Error } from './core.ts';
import { setup, canonical, owner, baselineCommit, research, planFor, now } from './submission-optimization.fixture.ts';

const code=(expected:string)=>(error:unknown)=>error instanceof V2Error&&error.code===expected;
// Synthetic mechanics only. Decoding these pixels never constitutes creative QC.
async function fixture(proofsEnabled=true){
  const f=await setup(),proofs=new Map<string,EvidenceVerification>(),reads:string[]=[],proofReads:string[]=[];
  const artifacts:ArtifactStore={
    get:(...args)=>{reads.push(args[2]);return f.store.getArtifact(...args);},
    put:(...args)=>f.store.putArtifact(...args),
    ...(proofsEnabled?{getEvidenceVerification:async(o:string,id:string,sha:string)=>{
      assert.equal(o,owner);assert.equal(id,f.id);proofReads.push(sha);
      const proof=proofs.get(sha);return proof===undefined?undefined:structuredClone(proof);
    }}:{}),
  };
  const orchestrator=new OnepageOrchestrator({store:f.store,artifacts,compile:canonical,baselineCommit});
  const bytes=await sharp({create:{width:80,height:80,channels:3,background:'#448877'}}).png().toBuffer();
  const proof=await createEvidenceVerification(f.read(),bytes,'image/png');proofs.set(proof.sha256,proof);
  const data={research:research(),inspections:[{id:'synthetic-inspection',sourceId:'s1',itemId:'art1',artifactHash:proof.sha256,method:'host_pixels',observations:'Synthetic host observation for mechanics; not real creative review.',inspectedAt:now()}],references:[] as Record<string,unknown>[]};
  return {...f,orchestrator,proofs,proof,bytes,reads,proofReads,data};
}

test('transient evidence supports research, plan and unchanged resubmissions without retaining or fetching image bytes',async()=>{
  const f=await fixture();try{
    f.data.references.push({id:'synthetic-eo',kind:'eo',status:'inspected',sourceUrl:'https://cdn.shopify.com/synthetic-reference.png',originPageUrl:'https://pawfecthouse.com/products/synthetic-reference',brand:'pawfecthouse',role:'icon',artifactHash:f.proof.sha256,permission:'Synthetic authorized test pixels only.',observedAt:now(),observations:'Synthetic reference fixture, not an approved EO.'});
    await assert.rejects(async()=>f.store.getArtifact(owner,f.id,f.proof.sha256),code('NOT_FOUND'));
    await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);
    assert.equal(f.proofReads.length,1,'same bytes are technically verified once per submission, while source/reference checks still run');
    assert.deepEqual(f.read().qc,{});assert.deepEqual(f.read().approvals,[]);assert.deepEqual(f.read().completed,[]);
    const requirements=await f.orchestrator.getRuleOrEvidence(owner,f.id,'qc-requirements:research');
    assert(requirements.inputHashes.includes(f.proof.sha256));assert(requirements.criteria.includes('media_coverage'));
    const plan=planFor(f.read());await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);
    const before=f.read(),sameResearch=await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);
    assert.equal(sameResearch.submission?.status,'UNCHANGED');
    const samePlan=await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);
    assert.equal('submission' in samePlan?samePlan.submission.status:undefined,'UNCHANGED');
    assert.equal(f.read().contentRevision,before.contentRevision);assert.equal(f.read().planHash,before.planHash);
    assert.deepEqual(f.read().qc,{});assert.deepEqual(f.read().approvals,[]);assert.deepEqual(f.reads,[]);
    assert.equal(f.proofReads.length,4,'every resubmission revalidates the server receipt');
  }finally{f.store.close();}
});

test('missing proof preserves existing durable-byte validation, including adapters without the optional method',async()=>{
  for(const enabled of [true,false]){
    const f=await fixture(enabled);try{
      f.proofs.clear();f.store.putArtifact(owner,f.id,f.bytes,'image/png');
      await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);
      assert.deepEqual(f.reads,[f.proof.sha256]);assert.equal(f.read().inspections[0].artifactHash,f.proof.sha256);
      const state=await f.orchestrator.state(owner,f.id);
      assert.equal(Object.hasOwn(state,'artifactRetention'),enabled);
    }finally{f.store.close();}
  }
});

test('wrong identity/hash, expiry, validator and stale verification reject without durable-byte fallback or job writes',async()=>{
  const f=await fixture();try{
    // Even an available legacy artifact cannot rescue an invalid server record.
    f.store.putArtifact(owner,f.id,f.bytes,'image/png');
    const invalid:Record<string,unknown>[]=[
      {owner:'other-owner'},{jobId:'00000000-0000-4000-8000-000000000000'},{sha256:'0'.repeat(64)},
      {expiresAt:new Date(Date.now()-1000).toISOString()},
      {expiresAt:new Date(Date.parse(f.read().expiresAt)+1000).toISOString()},
      {validatedAt:new Date(Date.parse(f.read().createdAt)-1000).toISOString()},
      {validatorVersion:'unreviewed-decoder-policy'},
    ];
    const before=f.read();
    for(const change of invalid){
      f.proofs.set(f.proof.sha256,{...f.proof,...change} as EvidenceVerification);
      await assert.rejects(f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data),code('EVIDENCE_VERIFICATION_INVALID'));
      assert.deepEqual(f.read(),before);
    }
    assert.deepEqual(f.reads,[]);
    await assert.rejects(f.orchestrator.submitResearch('other-owner',f.id,f.rev(),f.data),code('NOT_FOUND'));
  }finally{f.store.close();}
});

test('verification never supplies missing inspection, source bindings, capabilities, timestamps or same-brand EO authority',async()=>{
  const f=await fixture();try{
    const submit=(data:unknown)=>f.orchestrator.submitResearch(owner,f.id,f.rev(),data);
    await assert.rejects(submit({...f.data,inspections:[{...f.data.inspections[0],itemId:'absent-item'}]}),code('EVIDENCE_ITEM_MISMATCH'));
    await assert.rejects(submit({...f.data,inspections:[{...f.data.inspections[0],inspectedAt:new Date(Date.now()+120_000).toISOString()}]}),code('FUTURE_EVIDENCE'));
    await assert.rejects(submit({...f.data,references:[{id:'wrong-brand',kind:'eo',status:'inspected',artifactHash:f.proof.sha256,sourceUrl:'https://giftsoul.co/products/example',brand:'giftsoul',role:'icon',permission:'Synthetic only.',observedAt:now(),observations:'Foreign-brand reference must remain rejected.'}]}),code('EO_REFERENCE_SCOPE'));
    f.store.update(owner,f.id,f.rev(),j=>({...j,input:{...j.input,capabilities:{...j.input.capabilities,imageInspection:false}}}));
    await assert.rejects(submit(f.data),code('HOST_VISION_UNAVAILABLE'));
    f.store.update(owner,f.id,f.rev(),j=>({...j,input:{...j.input,capabilities:{...j.input.capabilities,imageInspection:true,artifactTransfer:false}}}));
    await assert.rejects(submit(f.data),code('HOST_ARTIFACT_TRANSFER_UNAVAILABLE'));
    f.store.update(owner,f.id,f.rev(),j=>({...j,input:{...j.input,capabilities:{...j.input.capabilities,artifactTransfer:true}}}));
    await submit({...f.data,inspections:[]});
    await f.orchestrator.getStageContext(owner,f.id);await f.orchestrator.advance(owner,f.id,f.rev());
    await f.orchestrator.getStageContext(owner,f.id);const blocked=await f.orchestrator.advance(owner,f.id,f.rev());
    assert(blocked.blockers.some(v=>v.startsWith('PIXEL_RECEIPT_REQUIRED:')));
    assert.deepEqual(f.read().qc,{});assert.deepEqual(f.read().approvals,[]);
  }finally{f.store.close();}
});

test('a stale verification also blocks unchanged research and plan retries without relabeling prior state',async()=>{
  const f=await fixture();try{
    await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);
    const plan=planFor(f.read());await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);
    const before=f.read();
    f.proofs.set(f.proof.sha256,{...f.proof,validatorVersion:'obsolete-policy'} as unknown as EvidenceVerification);
    await assert.rejects(f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data),code('EVIDENCE_VERIFICATION_INVALID'));
    await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),plan),code('EVIDENCE_VERIFICATION_INVALID'));
    assert.deepEqual(f.read(),before);assert.deepEqual(f.reads,[]);
  }finally{f.store.close();}
});

test('evidence proofs cannot substitute for persisted output-slot bytes or retained output validation',async()=>{
  const f=await fixture();try{
    await f.orchestrator.submitResearch(owner,f.id,f.rev(),f.data);
    const plan=planFor(f.read());await f.orchestrator.submitPlan(owner,f.id,f.rev(),plan);
    // Seed only the synthetic prerequisite boundary; output bytes must still be fetched.
    f.store.update(owner,f.id,f.rev(),j=>({...j,stepIndex:j.snapshot.packet.execution.indexOf('GENERATE_SLOT_BY_SLOT'),completed:j.snapshot.packet.execution.slice(0,j.snapshot.packet.execution.indexOf('GENERATE_SLOT_BY_SLOT'))}));
    await f.orchestrator.getStageContext(owner,f.id);
    const proofCalls=f.proofReads.length;
    await assert.rejects(f.orchestrator.submitAsset(owner,f.id,f.rev(),{slot:'banner_desktop',sha256:f.proof.sha256}),code('NOT_FOUND'));
    assert.equal(f.proofReads.length,proofCalls,'output binding never consults evidence proofs');
    assert.deepEqual(f.read().assets,{});
    f.store.update(owner,f.id,f.rev(),j=>({...j,assets:{banner_desktop:{sha256:f.proof.sha256,width:2560,height:960,format:'webp',planHash:j.planHash,contentRevision:j.contentRevision}}}));
    const before=f.read();
    await assert.rejects(f.orchestrator.submitPlan(owner,f.id,f.rev(),plan),code('NOT_FOUND'));
    assert.deepEqual(f.read(),before);assert(f.reads.length>=2);
  }finally{f.store.close();}
});

test('state and stage context disclose transient evidence honestly without advertising a source-image download',async()=>{
  const f=await fixture();try{
    const state=await f.orchestrator.state(owner,f.id),context=await f.orchestrator.getStageContext(owner,f.id);
    assert.deepEqual(state.artifactRetention,context.artifactRetention);
    assert.equal(state.artifactRetention?.mode,'hybrid-evidence-receipts');
    assert.equal(state.artifactRetention?.visualInspectionRequired,true);
    assert.equal(state.artifactRetention?.verificationIsVisualInspection,false);
    assert.match(state.artifactRetention!.sourceAndReferenceBytes,/raw bytes are not retained/);
    assert.match(state.artifactRetention!.generatedOutputBytes,/require persisted actual bytes/);
    assert.match(state.artifactRetention!.instruction,/not an image download or approval/);
    assert.deepEqual(context.artifacts,{});assert.deepEqual(f.read().approvals,[]);
  }finally{f.store.close();}
});
