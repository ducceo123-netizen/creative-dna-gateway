import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const cache=new URL('../node_modules/.cache/',import.meta.url);mkdirSync(cache,{recursive:true});
const dir=mkdtempSync(fileURLToPath(new URL('uid-brand-compiler-',cache))),bundle=join(dir,'gateway.cjs');
// Exercise the deployed CJS runtime; the pre-existing legacy source has an ESM TDZ.
buildSync({entryPoints:[new URL('../server.ts',import.meta.url).pathname],bundle:true,platform:'node',format:'cjs',packages:'external',outfile:bundle,logLevel:'silent'});
const {compileOnepageJob}=createRequire(import.meta.url)(bundle);
after(()=>rmSync(dir,{recursive:true,force:true}));
import {sourceHashes} from '../supabase/functions/_shared/creative-quality.ts';

test('compiler verifies and pins fresh full target DNA on each compile, using matching template/playbooks',async()=>{
 const originalFetch=globalThis.fetch;
 try{
  for(const brand of ['soulprise','giftsoul']){
   const resolver={brand:{slug:brand},branch:{slug:'onepage-system'},brand_dna:{slug:brand+'-dna',version:'compiler-synthetic-1',content_md:'Synthetic '+brand+' voice/light/personality, not a real brand rule.',metadata:{}}};
   const hashes=await sourceHashes(resolver),calls:any[]=[];
   globalThis.fetch=async (_url:any,init:any)=>{
    const input=JSON.parse(init.body);calls.push({url:String(_url),...input});
    const data=input.action==='resolve'?resolver:{resolved:{brand,branch:'onepage-system'},creative_quality_contract:{source_hashes:hashes,rules:[]}};
    return new Response(JSON.stringify(data),{status:200});
   };
   const first=await compileOnepageJob(brand),second=await compileOnepageJob(brand);
   assert.equal(first.ok,true);assert.equal(second.ok,true);
   assert.equal(calls.filter(x=>x.action==='resolve').length,2);
   assert.equal(calls.filter(x=>x.url.endsWith('/creative-dna-compile-onepage')).length,2);
   assert.deepEqual(first.data.onepage_brand_dna,resolver.brand_dna);
   assert.equal(first.data.onepage_brand_context.source_hash,hashes.brand_dna);
   for(const mode of ['gtk','faq']){
    assert.equal(first.data.ui_mapping_templates[mode].brand_style,undefined);
    assert.equal(first.data.ui_mapping_templates[mode].portable_quality_playbook.brand,brand);
    assert.deepEqual(first.data.ui_mapping_templates[mode].portable_quality_playbook,first.data.portable_quality_playbook);
   }
   assert.deepEqual(first.data.onepage_brand_context,second.data.onepage_brand_context);
  }
 }finally{globalThis.fetch=originalFetch;}
});

test('compiler returns a sanitized read failure when another brand DNA is returned',async()=>{
 const originalFetch=globalThis.fetch;
 try{
  globalThis.fetch=async(_url:any,init:any)=>new Response(JSON.stringify(JSON.parse(init.body).action==='resolve'
   ?{brand:{slug:'giftsoul'},branch:{slug:'onepage-system'},brand_dna:{content_md:'Untrusted wrong-brand source.'}}
   :{resolved:{brand:'soulprise',branch:'onepage-system'},creative_quality_contract:{source_hashes:{brand_dna:'f'.repeat(64)}}}),{status:200});
  const result=await compileOnepageJob('SoulPrise');
  assert.equal(result.ok,false);assert.equal(result.status,502);
  assert.equal(result.data.ui_mapping_template,undefined);
  assert.equal(JSON.stringify(result).includes('Untrusted wrong-brand'),false);
 }finally{globalThis.fetch=originalFetch;}
});
