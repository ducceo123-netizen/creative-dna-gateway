import test from 'node:test';
import assert from 'node:assert/strict';
import { readStoredZip, writeStoredZip } from './delivery-zip.ts';
import { hash, V2Error } from './core.ts';
import { createPreviewLoader, type PreviewStore } from './preview-access.ts';
import type { StoredJob } from './store.ts';
import { createSyntheticPreviewFixture } from './preview-test-fixture.ts';

const code=(expected:string)=>(e:unknown)=>e instanceof V2Error&&e.code===expected;
const uuid='41a04f74-7925-4788-9867-3467fe9b9493';
const fixtures=new Map<string,Promise<Awaited<ReturnType<typeof createSyntheticPreviewFixture>>>>();
async function fixture(mode:'gtk'|'faq'='gtk'){
 if(!fixtures.has(mode))fixtures.set(mode,createSyntheticPreviewFixture(mode));const original=await fixtures.get(mode)!;let job=structuredClone(original.job),zip:Buffer=Buffer.from(original.zip),reads=0,artifacts=0;
 const store:PreviewStore={read:async(owner,id)=>{reads++;if(owner!==job.owner||id!==job.jobId)throw new V2Error('NOT_FOUND','Not found.',404);return structuredClone(job);},getArtifact:async(owner,id,sha)=>{artifacts++;if(owner!==job.owner||id!==job.jobId||sha!==job.render.previewBundle.sha256)throw new V2Error('NOT_FOUND','Not found.',404);return Buffer.from(zip);}};
 const rewrite=(mutate:(entries:ReturnType<typeof readStoredZip>)=>void)=>{const entries=readStoredZip(zip);mutate(entries);zip=writeStoredZip(entries);job.render.previewBundle.sha256=hash(zip);job.render.previewBundle.byteLength=zip.length;};
 return {store,get job(){return job;},set job(j:StoredJob){job=j;},get zip(){return zip;},set zip(b:Buffer){zip=b;},get reads(){return reads;},get artifacts(){return artifacts;},rewrite};
}

for(const mode of ['gtk','faq'] as const)test(`verified ${mode} preview serves exact current canonical files without approval or mutations`,{timeout:120_000},async()=>{
 const f=await fixture(mode),before=structuredClone(f.job),load=createPreviewLoader(),preview=await load(f.store,f.job.owner,uuid,f.job.render.inputHash);
 assert.equal(preview.canonicalHtml,f.job.render.html);assert.equal(preview.css,f.job.render.css);assert.equal(preview.previewIdentity.jobId,uuid);assert.equal(preview.previewIdentity.contentRevision,1);assert.equal(preview.brand,'pawfecthouse');
 assert.deepEqual(preview.templateAssetBindings,f.job.snapshot.packet.template_asset_bindings);assert.deepEqual(preview.previewIdentity.assetHashes,Object.fromEntries(Object.entries(f.job.assets).map(([s,a]:[string,any])=>[s,a.sha256])));
 for(const path of preview.paths){const bytes=preview.readFile(path);assert.deepEqual(bytes,readStoredZip(f.zip).find(e=>e.name===path)!.bytes);bytes.fill(0);assert.notDeepEqual(preview.readFile(path),bytes);}
 for(const path of ['review.html','preview-manifest.json','desktop.png','../styles.css','styles.css?x=1','assets/../../index.html','assets/'+'0'.repeat(64)+'.webp'])assert.throws(()=>preview.readFile(path),code('PREVIEW_FILE_NOT_FOUND'));
 assert.ok(Object.isFrozen(preview));assert.ok(Object.isFrozen(preview.previewIdentity.assetHashes));assert.ok(Object.isFrozen(preview.manifest.files));
 await load(f.store,f.job.owner,uuid,f.job.render.inputHash);assert.equal(f.artifacts,1);assert.equal(f.reads,3,'fresh authorized state read on cache hit; miss rereads after artifact load');assert.deepEqual(f.job,before);
});

test('fresh job guards reject wrong owner, expiry, cancellation, stale hashes and current plan/asset/template drift',async()=>{
 const original=await fixture();const load=createPreviewLoader();await assert.rejects(load(original.store,'another-owner',uuid,original.job.render.inputHash),code('NOT_FOUND'));assert.equal(original.artifacts,0);
 for(const [expected,mutate]of [
  ['NOT_FOUND',(j:any)=>{j.expiresAt=new Date(Date.now()-1).toISOString();}],['CANCELLED',(j:any)=>{j.state='CANCELLED';}],['PREVIEW_NOT_READY',(j:any)=>{delete j.render;}],
  ['PREVIEW_STALE',(j:any)=>{j.contentRevision++;}],['PREVIEW_INVALID',(j:any)=>{j.plan.copy.title_01='changed';}],['PREVIEW_INVALID',(j:any)=>{j.assets.banner_desktop.sha256='0'.repeat(64);}],
  ['PREVIEW_INVALID',(j:any)=>{j.snapshot.packet.template_asset_bindings.occasion_story_01='occasion_02';}],['PREVIEW_INVALID',(j:any)=>{j.snapshot.packet.ui_mapping_templates.gtk.sha256.css='1'.repeat(64);}],
  ['PREVIEW_INVALID',(j:any)=>{j.input.brand='unknown';}],['PREVIEW_INVALID',(j:any)=>{j.render.html+='<script>alert(1)</script>';j.render.boundHtmlHash=hash(j.render.html);j.render.previewBundle.boundHtmlHash=j.render.boundHtmlHash;j.render.htmlArtifact.sha256=hash(j.render.html);j.render.htmlArtifact.byteLength=Buffer.byteLength(j.render.html);}]
 ] as Array<[string,(j:any)=>void]>){const f=await fixture();mutate(f.job);await assert.rejects(load(f.store,f.job.owner,uuid,original.job.render.inputHash),code(expected));assert.equal(f.artifacts,0);}
 await assert.rejects(load(original.store,original.job.owner,uuid,'0'.repeat(64)),code('PREVIEW_STALE'));
});

test('archive byte, CRC, manifest identity, file hashes, aliases and allowlist corruption fail closed',async()=>{
 const mutations:Array<(entries:ReturnType<typeof readStoredZip>)=>void>=[
  e=>{e.find(x=>x.name==='index.html')!.bytes=Buffer.from('<script>untrusted</script>');},
  e=>{e.find(x=>x.name==='review.html')!.name='untrusted.html';},
  e=>{e.splice(e.findIndex(x=>x.name==='styles.css'),1);},
  ...[(m:any)=>{m.jobId='another-job';},(m:any)=>{m.contentRevision++;},(m:any)=>{m.assetHashes.banner_desktop='0'.repeat(64);},(m:any)=>{m.templateAssetBindings.occasion_story_01='occasion_02';},(m:any)=>{m.files[0].sha256='0'.repeat(64);},(m:any)=>{m.files[1]={...m.files[0]};},(m:any)=>{m.feedback.automaticSubmission=true;}].map(mutate=>(e:ReturnType<typeof readStoredZip>)=>{const m=e.find(x=>x.name==='preview-manifest.json')!,doc=JSON.parse(m.bytes.toString());mutate(doc);m.bytes=Buffer.from(JSON.stringify(doc));}),
 ];
 for(const mutate of mutations){const f=await fixture();f.rewrite(mutate);await assert.rejects(createPreviewLoader()(f.store,f.job.owner,uuid,f.job.render.inputHash),code('PREVIEW_INVALID'));}
 const crc=await fixture();crc.zip[100]^=1;crc.job.render.previewBundle.sha256=hash(crc.zip);await assert.rejects(createPreviewLoader()(crc.store,crc.job.owner,uuid,crc.job.render.inputHash),code('PREVIEW_INVALID'));
 const wrongHash=await fixture();wrongHash.zip[100]^=1;await assert.rejects(createPreviewLoader()(wrongHash.store,wrongHash.job.owner,uuid,wrongHash.job.render.inputHash),code('PREVIEW_INVALID'));
});

test('cache obeys byte/entry/TTL bounds and never bypasses fresh authorization or caches a failed verification',async()=>{
 let time=0;const load=createPreviewLoader({maxEntries:1,ttlMs:10,now:()=>time}),a=await fixture(),b=await fixture();
 await load(a.store,a.job.owner,uuid,a.job.render.inputHash);await load(a.store,a.job.owner,uuid,a.job.render.inputHash);assert.equal(a.artifacts,1);
 time=11;await load(a.store,a.job.owner,uuid,a.job.render.inputHash);assert.equal(a.artifacts,2);
 await load(b.store,b.job.owner,uuid,b.job.render.inputHash);await load(a.store,a.job.owner,uuid,a.job.render.inputHash);assert.equal(a.artifacts,3,'entry cap evicts a prior store identity');
 a.job.storageRevision++;await load(a.store,a.job.owner,uuid,a.job.render.inputHash);assert.equal(a.artifacts,4,'revision change cannot reuse an earlier guard');
 a.job.state='CANCELLED';await assert.rejects(load(a.store,a.job.owner,uuid,a.job.render.inputHash),code('CANCELLED'));assert.equal(a.artifacts,4);
 const noCache=createPreviewLoader({maxBytes:1});await noCache(b.store,b.job.owner,uuid,b.job.render.inputHash);await noCache(b.store,b.job.owner,uuid,b.job.render.inputHash);assert.equal(b.artifacts,3,'oversized entries are not cached');
 const bad=await fixture(),good=Buffer.from(bad.zip),badLoad=createPreviewLoader();bad.zip[100]^=1;await assert.rejects(badLoad(bad.store,bad.job.owner,uuid,bad.job.render.inputHash),code('PREVIEW_INVALID'));bad.zip=good;await badLoad(bad.store,bad.job.owner,uuid,bad.job.render.inputHash);assert.equal(bad.artifacts,2);
 assert.throws(()=>createPreviewLoader({maxBytes:32*1024*1024+1}),code('PREVIEW_CACHE_LIMIT'));
});

test('revision changes during archive retrieval are rejected before a live preview is returned',async()=>{
 const f=await fixture(),get=f.store.getArtifact;f.store.getArtifact=async(...args)=>{const bytes=await get(...args);f.job.storageRevision++;return bytes;};
 await assert.rejects(createPreviewLoader()(f.store,f.job.owner,uuid,f.job.render.inputHash),code('PREVIEW_STALE'));
});

test('concurrent same-owner preview requests coalesce archive verification while every request checks live ownership',async()=>{
 const f=await fixture(),load=createPreviewLoader(),get=f.store.getArtifact;let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 f.store.getArtifact=async(...args)=>{await gate;return get(...args);};
 const requests=Array.from({length:19},()=>load(f.store,f.job.owner,uuid,f.job.render.inputHash));
 await assert.rejects(load(f.store,'other-owner',uuid,f.job.render.inputHash),code('NOT_FOUND'));release();
 const previews=await Promise.all(requests);assert.equal(f.artifacts,1);assert.equal(f.reads,39);for(const p of previews)assert.equal(p.canonicalHtml,f.job.render.html);
});
