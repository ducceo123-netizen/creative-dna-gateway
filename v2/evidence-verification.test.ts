import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import sharp from '../tools/creative-quality/sharp.ts';
import { hash, V2Error } from './core.ts';
import { SqliteStore } from './store.ts';
import { createEvidenceVerification, validateEvidenceVerification, EVIDENCE_VALIDATOR_VERSION } from './evidence-verification.ts';

const code=(expected:string)=>(error:unknown)=>error instanceof V2Error&&error.code===expected;
const pixels=()=>sharp({create:{width:13,height:7,channels:3,background:'#28a078'}});
test('actual bounded image decode derives hash and dimensions without storing pixels or claiming visual inspection',async()=>{
 const store=new SqliteStore(':memory:'),job=store.create('owner','decode','decode',{});
 try{
  for(const format of ['png','jpeg','webp'] as const){
   const bytes=await pixels().toFormat(format).toBuffer(),original=Buffer.from(bytes),proof=await createEvidenceVerification(job,bytes,`image/${format}`);
   assert.equal(proof.sha256,hash(original));assert.equal(proof.byteLength,original.length);assert.equal(proof.width,13);assert.equal(proof.height,7);assert.equal(proof.mime,`image/${format}`);
   assert.equal(proof.bytesRetained,false);assert.equal(proof.visualInspectionPerformed,false);assert.equal(proof.validatorVersion,EVIDENCE_VALIDATOR_VERSION);assert.deepEqual(bytes,original);
   assert.equal(Object.keys(proof).length,13);assert.deepEqual(validateEvidenceVerification(proof,job,proof.sha256),proof);assert.notEqual(validateEvidenceVerification(proof,job,proof.sha256),proof);
  }
  const bytes=await pixels().png().toBuffer(),original=Buffer.from(bytes),pending=createEvidenceVerification(job,bytes,'image/png');bytes.fill(0);
  assert.equal((await pending).sha256,hash(original),'request mutation cannot race hash against full decode');
 }finally{store.close();}
});

test('unsupported, corrupt, truncated and mislabeled bytes fail; no client hash can replace full decoding',async()=>{
 const store=new SqliteStore(':memory:'),job=store.create('owner','bad-image','bad-image',{});
 try{
  const bytes=await pixels().png().toBuffer();
  await assert.rejects(createEvidenceVerification(job,bytes,'image/jpeg'),code('ASSET_TYPE'));
  for(const invalid of [Buffer.alloc(0),Buffer.from('not an image'),bytes.subarray(0,bytes.length-15),Buffer.alloc(32*1024*1024+1)])await assert.rejects(createEvidenceVerification(job,invalid,'image/png'),code('EVIDENCE_BYTES_INVALID'));
  await assert.rejects(createEvidenceVerification(job,bytes,'image/svg+xml'),code('EVIDENCE_BYTES_INVALID'));
 }finally{store.close();}
});

test('proof validation rejects malformed shapes, forged identity, flags, expiry and validator version',async()=>{
 const store=new SqliteStore(':memory:'),job=store.create('owner','shape','shape',{});
 try{
  const proof=await createEvidenceVerification(job,await pixels().png().toBuffer(),'image/png');
  const bad:unknown[]=[null,[],Object.create(proof),{...proof,extra:'untrusted'},Object.fromEntries(Object.entries(proof).filter(([k])=>k!=='width'))];
  for(const patch of [{owner:'other'},{jobId:'other'},{sha256:'0'.repeat(64)},{mime:'image/svg+xml'},{byteLength:0},{byteLength:32*1024*1024+1},{width:0},{width:1.1},{width:32_000_000},{height:NaN},{bytesRetained:true},{visualInspectionPerformed:true},{validatorVersion:'unverified'},{expiresAt:new Date(Date.parse(job.expiresAt)+1).toISOString()},{validatedAt:new Date(Date.parse(job.createdAt)-1).toISOString()},{validatedAt:new Date(Date.now()+60_000).toISOString()},{validatedAt:'yesterday'}])bad.push({...proof,...patch});
  const accessor={...proof};Object.defineProperty(accessor,'width',{enumerable:true,get(){throw Error('must never evaluate a proof getter');}});bad.push(accessor);
  for(const candidate of bad)assert.throws(()=>validateEvidenceVerification(candidate,job,proof.sha256),code('EVIDENCE_VERIFICATION_INVALID'));
  assert.throws(()=>validateEvidenceVerification(proof,job,'not-a-hash'),code('EVIDENCE_VERIFICATION_INVALID'));
  assert.throws(()=>validateEvidenceVerification(proof,{...job,expiresAt:new Date(Date.now()-1).toISOString()},proof.sha256),code('EVIDENCE_VERIFICATION_INVALID'));
 }finally{store.close();}
});

test('SQLite proof storage is immutable, owner/job bound, durable, and retains no source image bytes',async()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'uid-evidence-'))),filename=join(dir,'state.sqlite');let store=new SqliteStore(filename);
 try{
  const job=store.create('owner','proof','proof',{}),other=store.create('owner','other','other',{}),proof=await createEvidenceVerification(job,await pixels().png().toBuffer(),'image/png');
  const first=store.putEvidenceVerification('owner',job.jobId,proof);assert.deepEqual(first,proof);
  const later={...proof,validatedAt:new Date().toISOString()};assert.deepEqual(store.putEvidenceVerification('owner',job.jobId,later),first);
  assert.throws(()=>store.putEvidenceVerification('owner',job.jobId,{...proof,width:12}),code('EVIDENCE_VERIFICATION_CONFLICT'));
  assert.throws(()=>store.putEvidenceVerification('owner',other.jobId,proof),code('EVIDENCE_VERIFICATION_INVALID'));
  assert.throws(()=>store.getEvidenceVerification('other',job.jobId,proof.sha256),code('NOT_FOUND'));
  assert.throws(()=>store.getEvidenceVerification('owner',job.jobId,'invalid'),code('ASSET_HASH'));
  assert.equal(store.getEvidenceVerification('owner',other.jobId,proof.sha256),undefined);
  assert.equal(store.getEvidenceVerification('owner',job.jobId,'0'.repeat(64)),undefined);assert.equal(store.read('owner',job.jobId).storageRevision,0);
  store.close();store=new SqliteStore(filename);assert.deepEqual(store.getEvidenceVerification('owner',job.jobId,proof.sha256),first);
  const inspect=new DatabaseSync(filename);try{
   assert.equal(inspect.prepare('SELECT count(*) AS n FROM artifacts').get()!.n,0);assert.equal(inspect.prepare('SELECT count(*) AS n FROM evidence_verifications').get()!.n,1);
   inspect.prepare('UPDATE evidence_verifications SET document=?').run(JSON.stringify({...proof,visualInspectionPerformed:true}));
   assert.throws(()=>store.getEvidenceVerification('owner',job.jobId,proof.sha256),code('EVIDENCE_VERIFICATION_INVALID'));
  }finally{inspect.close();}
 }finally{store.close();rmSync(dir,{recursive:true});}
});

test('SQLite charges exact proof UTF-8 bytes, rolls back quota failures and cascades expiry',async()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'uid-evidence-quota-'))),filename=join(dir,'state.sqlite');let store=new SqliteStore(filename);
 try{
  const job=store.create('owner','quota','quota',{note:'Unicode 🎨'}),proof=await createEvidenceVerification(job,await pixels().png().toBuffer(),'image/png');
  store.close();const inspect=new DatabaseSync(filename),used=Number(inspect.prepare('SELECT (SELECT sum(length(CAST(document AS BLOB))) FROM jobs)+(SELECT sum(length(CAST(document AS BLOB))) FROM history) AS n').get()!.n),size=Buffer.byteLength(JSON.stringify(proof),'utf8');inspect.close();
  store=new SqliteStore(filename,{maxBytes:used+size-1});assert.throws(()=>store.putEvidenceVerification('owner',job.jobId,proof),code('STORAGE_LIMIT'));assert.equal(store.getEvidenceVerification('owner',job.jobId,proof.sha256),undefined);store.close();
  store=new SqliteStore(filename,{maxBytes:used+size});store.putEvidenceVerification('owner',job.jobId,proof);store.putEvidenceVerification('owner',job.jobId,proof);
  assert.throws(()=>store.putArtifact('owner',job.jobId,Buffer.from([1]),'image/png'),code('STORAGE_LIMIT'));
  const now=Date.now;try{Date.now=()=>Date.parse(job.expiresAt);assert.throws(()=>store.getEvidenceVerification('owner',job.jobId,proof.sha256),code('NOT_FOUND'));assert.equal(store.pruneExpired(),1);}finally{Date.now=now;}
  const after=new DatabaseSync(filename);try{assert.equal(after.prepare('SELECT count(*) AS n FROM evidence_verifications').get()!.n,0);}finally{after.close();}
  store.create('owner','reuse-freed-quota','new',{});
 }finally{store.close();rmSync(dir,{recursive:true});}
});
