import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createServer, request as httpRequest } from 'node:http';
import { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { V2_MCP_CONTRACT, primaryUsesV2 } from '../mcp-v2-facade.ts';
import { ONEPAGE_BANNER_QC_FLAGS } from '../supabase/functions/_shared/onepage-banner-qc.ts';
import { sourceHashes } from '../supabase/functions/_shared/creative-quality.ts';
import { V1_BANNER_GUIDANCE } from '../uid-onepage-banner-review.ts';
import { LINE_COPY_CHECK, LINE_COPY_GUIDANCE } from '../uid-onepage-line-copy.ts';
import { MATERIALS_HANDOFF } from '../uid-onepage-materials.ts';
import { UID_EMBEDDED_UI_HTML } from '../uid-embedded-task-ui.ts';
import { runInNewContext } from 'node:vm';

// Exercise the same bundled CJS runtime deployed on V1. Its existing source
// cannot be imported directly as ESM due to an unrelated legacy TDZ declaration.
const cache = new URL('../node_modules/.cache/',import.meta.url);
mkdirSync(cache,{recursive:true});
const dir=mkdtempSync(fileURLToPath(new URL('uid-mcp-cutover-',cache)));
const bundle=join(dir,'gateway.cjs');
buildSync({entryPoints:[new URL('../server.ts',import.meta.url).pathname],bundle:true,platform:'node',format:'cjs',packages:'external',outfile:bundle,logLevel:'silent'});
const {createApp,checkRateLimit}=createRequire(import.meta.url)(bundle);
after(()=>rmSync(dir,{recursive:true,force:true}));

function parse(text:string){return JSON.parse(text.startsWith('{')?text:text.split('\n').filter(x=>x.startsWith('data:')).at(-1)!.slice(5));}
async function setup(forward?: (request:Request)=>Promise<Response>,onepageV2=true){
  const http=createServer();
  await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${(http.address() as any).port}`;
  http.on('request',createApp({onepageV2,mcpOrigin:origin,v2Forward:forward}));
  let next=0;
  const rpc=async(method:string,params:unknown={},path='/api/mcp',headers:Record<string,string>={})=>{
    const response=await fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...headers},body:JSON.stringify({jsonrpc:'2.0',id:++next,method,params})});
    const text=await response.text();return {response,text,packet:text?parse(text):undefined};
  };
  return {origin,rpc,close:()=>new Promise<void>((resolve,reject)=>http.close(error=>error?reject(error):resolve()))};
}

test('V1 fixed plugin receives banner direction outside the compiler packet, only for Onepage',async()=>{
  const f=await setup(undefined,false), originalFetch=globalThis.fetch;
  const brand='soulprise', branch='onepage-system';
  const resolver={brand:{slug:brand},branch:{slug:branch},brand_dna:{slug:'soulprise-dna',version:'test',content_md:'Synthetic Onepage brand fixture.',metadata:{}}};
  const compiled={resolved:{brand,branch},creative_quality_contract:{source_hashes:await sourceHashes(resolver),rules:[]}};
  globalThis.fetch=async(input,init)=>{
    if(String(input).startsWith(f.origin+'/'))return originalFetch(input,init);
    const request=JSON.parse(String(init?.body));
    return Response.json(request.action==='resolve'?{...resolver,branch:{slug:request.branch}}:compiled);
  };
  try{
    const call=async(name:string,args:object)=>(await f.rpc('tools/call',{name,arguments:args})).packet.result;
    const job=await call('compile_onepage_job',{brand});
    assert.equal(job.isError,false);
    assert.deepEqual(JSON.parse(job.content[0].text).resolved,{brand,branch});
    assert.ok(!job.content[0].text.includes(V1_BANNER_GUIDANCE.text));
    assert.deepEqual(job.content[1],V1_BANNER_GUIDANCE);
    assert.deepEqual(job.content[2],LINE_COPY_GUIDANCE);
    assert.deepEqual(job.content[3],MATERIALS_HANDOFF);
    const soulPacket=JSON.parse(job.content[0].text), style=soulPacket.onepage_material_direction;
    assert.equal(Object.keys(soulPacket)[0],"onepage_material_direction");
    assert.deepEqual(soulPacket.creative_quality_contract,compiled.creative_quality_contract);
    assert.match(style.occasion_icon,/four separate/);
    assert.match(style.style_reference,/#5B1A47.*#F9EFF6/);
    assert.match(style.photography,/human gesture/);
    assert.match(style.banner,/line promise/);
    assert.match(style.review,/EO_VISUAL_PARITY_UNVERIFIED/);
    const collection=await call('compile_onepage_job',{brand,source_type:'collection'});
    assert.equal(JSON.parse(collection.content[0].text).line_copy_review.instruction,LINE_COPY_GUIDANCE.text);
    assert.equal(collection.content.filter((x:any)=>x.text.includes(LINE_COPY_CHECK)).length,1);
    assert.deepEqual(JSON.parse(collection.content[0].text).onepage_material_direction,style);
    const scope=await call('evaluate_onepage_product_type_scope',{brand,requested_product_type:'Journal',
      scan_complete:true,has_more_pages:false,products:[{id:'1',title:'Travel',product_type:'Journal',url:'https://store.example/products/travel'}]});
    assert.deepEqual(scope.content[1],LINE_COPY_GUIDANCE);
    const template=await call('get_onepage_ui_template',{});
    assert.equal(template.content[1].text,LINE_COPY_CHECK);
    assert.match(job.content[1].text,/Never shrink title/);
    assert.deepEqual((await call('get_onepage_quality_playbook',{brand:'SoulPrise'})).content[1],V1_BANNER_GUIDANCE);
    for(const name of ['PawfectHouse','GiftSoul','SoulPrise']){
      const pack=await call('get_onepage_quality_playbook',{brand:name});
      assert.equal(pack.content.some((block:any)=>block.text.includes(style.style_reference)),name==='SoulPrise');
      assert.deepEqual(JSON.parse(pack.content[0].text),pack.structuredContent);
    }
    const resolved=await call('resolve_creative_dna',{brand:'SoulPrise',branch});
    assert.deepEqual(JSON.parse(resolved.content[0].text).onepage_material_direction,style);
    assert.doesNotMatch(JSON.stringify(template),/onepage_material_direction|#5B1A47/);
    assert.deepEqual((await call('resolve_creative_dna',{brand,branch})).content[1],V1_BANNER_GUIDANCE);
    const other=await call('resolve_creative_dna',{brand,branch:'home-hero'});
    assert.equal(other.isError,false);
    assert.ok(!JSON.stringify(other).includes(V1_BANNER_GUIDANCE.text));
    assert.ok(!JSON.stringify(other).includes(LINE_COPY_CHECK));
    assert.ok(!JSON.stringify(other).includes(MATERIALS_HANDOFF.text));
    assert.ok(!JSON.stringify(other).includes('onepage_material_direction'));
    const mismatch=await call('compile_onepage_job',{brand:'GiftSoul'});
    assert.equal(mismatch.isError,true);
    assert.ok(!JSON.stringify(mismatch).includes('onepage_material_direction'));
  }finally{globalThis.fetch=originalFetch;await f.close();}
});

test('V1 SoulPrise scans section references and rejects other stores through the installed tool names',async()=>{
  const f=await setup(undefined,false), originalFetch=globalThis.fetch;
  const origin='https://soulprise.co',page=origin+'/products/tote';
  const html='<img src="/soldout.png"><div class="uid-product-content-wrapper">'+
    '<div class="uid-product-content__banner"><img src="/hero.webp"></div>'+
    '<div class="uid-product-content__benefits">Why you’ll love it<img src="/benefit.webp"></div>'+
    '<div class="uid-product-content__details">Product Details<img src="/detail.png"></div>'+
    '<div class="uid-product-occasions"><img src="/moment.png"><div class="uid-occasions-items">'+
    ['https://pawfecthouse.com/foreign.png','/legacy.svg','/a.png','/b.webp'].map(src=>
      '<div class="uid-occasions__content-image"><picture><img src="'+src+'"></picture></div>').join('')+'</div></div></div>';
  const resolver={brand:{slug:'soulprise'},branch:{slug:'onepage-system'},brand_dna:{slug:'soulprise-dna',content_md:'Synthetic brand fixture.'}};
  const compiled={resolved:{brand:'soulprise',branch:'onepage-system'},creative_quality_contract:{source_hashes:await sourceHashes(resolver),rules:[]}};
  globalThis.fetch=async(input,init)=>{
    const url=String(input);
    if(url.startsWith(f.origin+'/'))return originalFetch(input,init);
    if(url===page+'.js')return Response.json({type:'Tote'});
    if(url===page)return new Response(html,{headers:{'content-type':'text/html'}});
    if(url.startsWith(origin+'/search/'))return Response.json({products:[]});
    const request=JSON.parse(String(init?.body));
    return Response.json(request.action==='resolve'?resolver:compiled);
  };
  try{
    const call=async(name:string,args:object)=>(await f.rpc('tools/call',{name,arguments:args})).packet.result;
    const args={brand:'soulprise',product_type:'Tote',related_terms:[],seed_product_urls:[page],limit:1,inspect_pixels:false};
    const scan=await call('scan_onepage_eo_store',args);
    const row=scan.structuredContent.candidates[0];
    assert.equal(row.markers.occasion,true);
    assert.deepEqual(row.image_urls,['/hero.webp','/benefit.webp','/detail.png','/moment.png'].map(x=>origin+x));
    assert.deepEqual(row.occasion_icon_candidates,[origin+'/a.png',origin+'/b.webp']);
    assert.equal(row.approval_status,'DISCOVERED_NOT_APPROVED');
    const job=await call('compile_onepage_job',{brand:'SoulPrise',product_line:'Tote',source_url:page});
    const sample=JSON.parse(job.content[0].text).eo_reference_intelligence.scan_candidates[0];
    assert.deepEqual(sample.occasion_icon_candidates,row.occasion_icon_candidates);
    assert.deepEqual(sample.image_urls,row.image_urls);
    const note='Synthetic inspection fixture for route validation.';
    const references=row.occasion_icon_candidates.map((image_url:string)=>({image_url,page_url:page,
      inspected_full_size:true,inspected_mobile_size:true,image_is_actual_store_icon:true,stroke_note:note,badge_note:note,palette_note:note}));
    const check=(overrides:object)=>call('evaluate_onepage_eo_store_references',{brand:'SoulPrise',store_origin:origin,references,...overrides});
    const valid=(await check({})).structuredContent;
    assert.equal(valid.status,'REFERENCE_REPORTED_REQUIRES_HOST_PIXEL_QA');
    assert.equal(valid.can_certify_visual_parity,false);
    const wrong='https://pawfecthouse.com';
    for(const args of [
      {store_origin:wrong,references:references.map((r:any)=>({...r,page_url:wrong+'/products/tote'}))},
      {references:[references[0],{...references[1],image_url:wrong+'/b.png'}]},
      {references:[references[0],{...references[1],image_url:origin+'/a.png?width=80'}]},
      {references:[references[0],{...references[1],image_url:origin+'/care.svg'}]},
    ]){
      const invalid=await check(args);
      assert.equal(invalid.isError,true);
      assert.equal(invalid.structuredContent.status,'REFERENCE_UNVERIFIED');
    }
  } finally {globalThis.fetch=originalFetch;await f.close();}
});

test('V1 exposes real supplied folder and ZIP links separately only for the current completed Onepage',async()=>{
  const f=await setup(undefined,false);
  const folder={label:'Mở thư mục materials',url:'https://example.org/folders/actual'};
  const zip={label:'Tải ZIP',url:'https://example.org/final.zip'};
  const preview={label:'HTML preview',url:'https://example.org/review/index.html'};
  const bound={branch:'onepage-system',task_id:'test-task',content_version:'r2',stage:'complete',result_links:[preview,folder,zip]};
  try{
    for(const name of ['show_uid_brands_review','get_uid_brands_native_workflow']){
      const call=async(args:object)=>(await f.rpc('tools/call',{name,arguments:args})).packet.result;
      const done=await call(bound), handoff=done.structuredContent.materials_handoff;
      assert.equal(handoff.verified_by_gateway,false);
      assert.deepEqual(handoff.links,[folder,zip]);
      assert.deepEqual(done.structuredContent.result_links,bound.result_links);
      assert.ok(done.content.some((x:any)=>x.text.includes('[Mở thư mục materials](<'+folder.url+'>)')));
      if(name==='show_uid_brands_review'){
        const nodes:Record<string,any>={}, anchors:any[]=[];
        const document={
          getElementById:(id:string)=>nodes[id]??={classList:{toggle(){},add(){}},replaceChildren(){anchors.length=0},append(node:any){anchors.push(node)}},
          createElement:(tag:string)=>({tag,style:{}}),querySelectorAll:()=>[],
        };
        let update:any, prompt='';
        const window={openai:{toolOutput:done.structuredContent,sendFollowUpMessage:(args:any)=>{prompt=args.prompt}},
          addEventListener:(_:string,fn:any)=>{update=fn}};
        runInNewContext(UID_EMBEDDED_UI_HTML.split('<script>')[1].split('</script>')[0],{document,window,URL});
        assert.deepEqual(anchors.map(x=>x.href),[folder.url,zip.url,preview.url]);
        assert.equal(anchors[0].textContent,folder.label);
        assert.equal(prompt,'');
        const next=(await call({...bound,stage:'packaging',content_version:'r3',result_links:[preview]})).structuredContent;
        update({detail:{globals:{toolOutput:next}}});
        assert.deepEqual(anchors.map(x=>x.href),[preview.url]);
        assert.equal(nodes.package.disabled,false);
        nodes.package.onclick();
        assert.match(prompt,/version r3.*onepage-system/);
        assert.match(prompt,/ZIP\/CRC.*mở thư mục materials/);
      }
      const noFolder=await call({...bound,result_links:[preview,zip]});
      assert.deepEqual(noFolder.structuredContent.materials_handoff.links,[zip]);
      assert.ok(!JSON.stringify(noFolder).includes('[Mở thư mục materials]('));
      const mislabeled=await call({...bound,result_links:[{...folder,url:zip.url}]});
      assert.deepEqual(mislabeled.structuredContent.materials_handoff.links,[zip]);
      const prepare=await call({...bound,stage:'packaging'});
      assert.deepEqual(prepare.structuredContent.materials_handoff.links,[]);
      assert.ok(prepare.content.some((x:any)=>x.text.includes(MATERIALS_HANDOFF.text)));
      const unbound=await call({...bound,task_id:undefined});
      assert.deepEqual(unbound.structuredContent.materials_handoff.links,[]);
      for(const extra of [{branch:'ldp'},{stage:'content_approval'},{workflow_state:{status:'blocked'}},{workflow_state:{status:'in_progress'}}]){
        assert.equal((await call({...bound,...extra})).structuredContent.materials_handoff,undefined);
      }
    }
  }finally{await f.close();}
});

test('V1 distinguishes a balanced banner, incomplete evidence and actual viewport defects',async()=>{
  const f=await setup(undefined,false);
  const note='Synthetic report for testing only. No actual creative assets inspected.';
  const inspections=['desktop','mobile'].map((viewport,i)=>({
    viewport,asset_id:'test-'+viewport,sha256:'sha256:'+String(i).repeat(64),
    generation_mode:'single_pass_integrated_final_banner',typography_in_final_image:true,
    contrast_treatment:'localized_feathered_soft_blur',scene_story_id:'travel',content_version:'test-v1',
    approved_title:'Personalized Luggage Tag',title_text_verified:true,method:'full_resolution_image_view',
    evidence_note:note, findings:Object.fromEntries(ONEPAGE_BANNER_QC_FLAGS.map(k=>[k,false])),
    mobile_balance:i?{headline_is_primary:true,scene_and_product_support_copy:true,negative_space_balanced:true,
      visual_hierarchy_preserved:true,recomposed_not_downscaled:true,inspection_note:note}:undefined,
  }));
  const check=async(rows:typeof inspections)=>{
    const {packet}=await f.rpc('tools/call',{name:'evaluate_onepage_banner_qc',arguments:{task_id:'test',content_version:'test-v1',inspections:rows}});
    const gate=packet.result.structuredContent;
    assert.deepEqual(JSON.parse(packet.result.content[0].text),gate);
    assert.equal(packet.result.isError,gate.status==='BLOCKED');
    assert.equal(gate.can_release,false);
    assert.equal(gate.pixel_inspected_by_server,false);
    return gate;
  };
  try{
    const clear=await check(inspections);
    assert.equal(clear.status,'REPORTED_CLEAR_REQUIRES_INDEPENDENT_VISUAL_QA');
    assert.deepEqual(clear.repair_viewports,[]);
    assert.deepEqual(clear.reviewed_assets.map((x:any)=>x.sha256),inspections.map(x=>x.sha256));
    assert.match(clear.next_action,/keep these exact reviewed assets/);
    assert.ok(clear.next_action.includes(LINE_COPY_CHECK));
    const [desktop,mobile]=inspections;
    const missing=await check([desktop,{...mobile,mobile_balance:undefined}]);
    assert.equal(missing.status,'BLOCKED');
    assert.deepEqual(missing.repair_viewports,[]);
    assert.doesNotMatch(missing.next_action,/recompose/i);
    const weak={...mobile,mobile_balance:{...mobile.mobile_balance!,headline_is_primary:false}};
    assert.deepEqual((await check([desktop,weak])).repair_viewports,['mobile']);
    const defect={...desktop,findings:{...desktop.findings,text_collides_with_person_or_product:true,unreadable_typography:true}};
    const repair=await check([defect,mobile]);
    assert.equal(repair.status,'BLOCKED');
    assert.deepEqual(repair.repair_viewports,['desktop']);
    assert.match(repair.next_action,/identical native and mapped sizes/);
    assert.match(repair.next_action,/tie or regression/);
    assert.deepEqual((await check([defect,weak])).repair_viewports,['desktop','mobile']);
    const stale=await check([defect,{...mobile,content_version:'old'}]);
    assert.equal(stale.status,'BLOCKED');
    assert.deepEqual(stale.repair_viewports,[]);
  }finally{await f.close();}
});

test('pinned V2 discovery advertises17 tools and rollback selection fails closed for invalid values',()=>{
  assert.equal(V2_MCP_CONTRACT.tools.length,17);
  assert.equal(primaryUsesV2({}),true);
  assert.equal(primaryUsesV2({UID_MCP_PRIMARY:'v1'}),false);
  assert.throws(()=>primaryUsesV2({UID_MCP_PRIMARY:'typo'}));
});

test('combined discovery preserves all25 V1 capabilities and advertises17 V2 tools; backup remains V1',async()=>{
  let forwarded=0;const f=await setup(async()=>{forwarded++;throw new Error('No network expected for discovery');});
  try{
    const main=await f.rpc('tools/list'),backup=await f.rpc('tools/list',{},'/api/mcp-v1');
    assert.equal(main.response.status,200,main.text);assert.equal(backup.response.status,200,backup.text);
    assert.equal(main.packet.result.tools.length,42);assert.equal(backup.packet.result.tools.length,25);
    const mainNames=new Set(main.packet.result.tools.map((t:any)=>t.name));
    for(const tool of backup.packet.result.tools){
      assert(mainNames.has(tool.name));
      const primary=main.packet.result.tools.find((t:any)=>t.name===tool.name);
      if(tool.name==='compile_onepage_job'){
        assert.deepEqual(primary.inputSchema,tool.inputSchema,'fixed-package inputs stay compatible');
        assert.deepEqual(primary.annotations,tool.annotations,'bootstrap remains honestly read-only');
        assert.equal(primary.annotations.readOnlyHint,true);
      }else assert.deepEqual(primary,tool,'non-Onepage capabilities remain unchanged');
    }
    for(const tool of V2_MCP_CONTRACT.tools)assert.deepEqual(main.packet.result.tools.find((t:any)=>t.name===tool.name),tool);
    const initialization={protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'cutover-test',version:'1'}};
    const init=await f.rpc('initialize',initialization),old=await f.rpc('initialize',initialization,'/api/mcp-v1');
    assert.equal(init.packet.result.serverInfo.version,'2.1.0');assert.equal(old.packet.result.serverInfo.version,'1.0.0');
    assert.match(init.packet.result.instructions,/Onepage execution uses the onepage_\* V2 tools/);
    assert.match(init.packet.result.instructions,/seven-day expiry/);
    assert.match(init.packet.result.instructions,/429.*never permits independent HTML/);
    assert.match(init.packet.result.instructions,/Fixed plugin packages/);
    assert.match(init.packet.result.instructions,/older bundled instructions differ/);
    assert.doesNotMatch(init.packet.result.instructions,/For Onepage execution, prefer compile_onepage_job first|Before Onepage packaging, refresh compile_onepage_job/);
    assert.match(old.packet.result.instructions,/For Onepage execution, prefer compile_onepage_job first/);
    assert.match(old.packet.result.instructions,/Before Onepage packaging, refresh compile_onepage_job/);
    assert.ok(old.packet.result.instructions.includes(LINE_COPY_CHECK));
    assert.ok(!init.packet.result.instructions.includes(LINE_COPY_CHECK));
    assert.ok(old.packet.result.instructions.includes(MATERIALS_HANDOFF.text));
    assert.ok(!init.packet.result.instructions.includes(MATERIALS_HANDOFF.text));
    const resources=await f.rpc('resources/list'),oldResources=await f.rpc('resources/list',{},'/api/mcp-v1');
    assert.deepEqual(resources.packet.result,oldResources.packet.result);
    const templates=await f.rpc('resources/templates/list');
    assert.deepEqual(templates.packet.result.resourceTemplates,V2_MCP_CONTRACT.resourceTemplates);
    const bootstrap=await f.rpc('tools/call',{name:'compile_onepage_job',arguments:{brand:'pawfecthouse'}});
    assert.equal(bootstrap.packet.result.isError,false);
    assert.ok(!bootstrap.text.includes(LINE_COPY_CHECK));
    const prepared=JSON.parse(bootstrap.packet.result.content[0].text);
    assert.equal(prepared.executionStarted,false);assert.equal(prepared.jobCreated,false);assert.equal(prepared.rulesLoaded,false);
    assert.equal(prepared.nextAction.tool,'onepage_start');
    assert.doesNotMatch(bootstrap.text,/ONEPAGE_V2_REQUIRED/);
    assert.equal(forwarded,0,'discovery, backup and read-only bootstrap cannot invoke upstream or create jobs');
  }finally{await f.close();}
});

test('fixed-package legacy call continues through genuine V2 tools without hidden writes or loss of input',async()=>{
  const forwarded:any[]=[];
  const f=await setup(async request=>{
    const packet=await request.json();forwarded.push({packet,authorization:request.headers.get('authorization')});
    return Response.json({jsonrpc:'2.0',id:packet.id,result:{isError:false,content:[{type:'text',text:JSON.stringify({synthetic:true,jobId:'synthetic-fixture-only'})}]}});
  });
  const originalFetch=globalThis.fetch;let externalCalls=0;
  globalThis.fetch=(input,init)=>{
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(url.origin!==f.origin){externalCalls++;throw new Error('Bootstrap must not fetch canonical data or start jobs');}
    return originalFetch(input,init);
  };
  try{
    // These are the existing ZIP's fields; no new package or hidden write envelope.
    const oldArgs={brand:'SoulPrise',product_line:'Synthetic line',source_type:'auto',theme:'Preserve this user theme',research:{privateDraft:'Do not echo this private draft'}};
    const boot=await f.rpc('tools/call',{name:'compile_onepage_job',arguments:oldArgs});
    assert.equal(boot.response.status,200);assert.equal(boot.packet.result.isError,false);assert.equal(forwarded.length,0);
    const data=JSON.parse(boot.packet.result.content[0].text);
    assert.deepEqual(data.nextAction.partialArguments,{brand:'soulprise',productLine:'Synthetic line',sourceType:'auto'});
    assert.equal(data.research.supplied,true);assert.equal(data.research.acceptedAsEvidence,false);
    assert.equal(data.briefContext.theme,oldArgs.theme);assert.doesNotMatch(boot.text,/Do not echo this private draft/);
    const args={...data.nextAction.partialArguments,brief:'Synthetic research-only fixture',executionMode:'research_only',idempotencyKey:'synthetic-task-one',capabilities:{artifactTransfer:false,imageInspection:false,videoPlayback:false}};
    const start=await f.rpc('tools/call',{name:data.nextAction.tool,arguments:args},'/api/mcp',{Authorization:'Bearer synthetic-unchanged'});
    assert.equal(start.response.status,200);assert.equal(start.response.headers.get('x-uid-onepage-backend'),'v2');
    assert.equal(forwarded.length,1);assert.deepEqual(forwarded[0].packet.params.arguments,args);assert.equal(forwarded[0].authorization,'Bearer synthetic-unchanged');
    // Legacy bootstrap stays callable under modern MCP metadata as well.
    const meta={[PROTOCOL_VERSION_META_KEY]:'2026-07-28',[CLIENT_INFO_META_KEY]:{name:'fixed-package-test',version:'1'},[CLIENT_CAPABILITIES_META_KEY]:{}};
    const modern=await f.rpc('tools/call',{name:'compile_onepage_job',arguments:{brand:'GiftSoul'},_meta:meta},'/api/mcp',{'MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/call','Mcp-Name':'compile_onepage_job'});
    assert.equal(modern.response.status,200);assert.equal(modern.packet.result.isError,false);assert.equal(forwarded.length,1);
    assert.equal(externalCalls,0,'legacy entry performs no canonical or other remote fetch');
  }finally{globalThis.fetch=originalFetch;await f.close();}
});

test('modern MCP metadata, legacy methods and explicit v1 rollback use SDK transport',async()=>{
  const f=await setup();
  try{
    const meta={[PROTOCOL_VERSION_META_KEY]:'2026-07-28',[CLIENT_INFO_META_KEY]:{name:'modern',version:'1'},[CLIENT_CAPABILITIES_META_KEY]:{}};
    const result=await f.rpc('tools/list',{_meta:meta},'/api/mcp',{'MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/list'});
    assert.equal(result.response.status,200,result.text);assert.equal(result.packet.result.tools.length,42);
    const mismatch=await f.rpc('tools/list',{_meta:meta});assert.equal(mismatch.response.status,400);
    for(const method of ['GET','DELETE']){const response=await fetch(f.origin+'/api/mcp',{method,headers:{Accept:'text/event-stream'}});assert.equal(response.status,405);await response.body?.cancel();}
    const invalid=await f.rpc('tools/list',{},'/api/mcp',{Accept:''});assert.equal(invalid.response.status,406);
  }finally{await f.close();}
  const old=await setup(async()=>{throw new Error('Rollback must not use V2');},false);
  try{const result=await old.rpc('tools/list');assert.equal(result.packet.result.tools.length,25);assert.equal(result.response.headers.get('x-uid-onepage-backend'),'v1');}finally{await old.close();}
});

test('V2 bypasses only old shared-IP admission, preserves errors/bytes/auth and never retries',async()=>{
  let calls=0;const sent:any[]=[];
  const f=await setup(async request=>{
    calls++;const packet=await request.json();sent.push({packet,authorization:request.headers.get('authorization')});
    if(packet.params.name==='onepage_get_stage_context')return Response.json({error:{code:'RATE_LIMIT',requestAccepted:false,retryable:true,retryAfterMs:3000}},{status:429,headers:{'Retry-After':'3','X-UID-Request-Accepted':'false'}});
    return new Response(`event: message\ndata: ${JSON.stringify({jsonrpc:'2.0',id:packet.id,result:{contents:[{uri:packet.params.uri,mimeType:'application/zip',blob:Buffer.from([0,255,128,0,13,10]).toString('base64')}]}})}\n\n`,{headers:{'Content-Type':'text/event-stream'}});
  });
  try{
    // Simulate unrelated V1 traffic at its existing shared budget, without sending a cloud burst.
    for(let i=0;i<125;i++)checkRateLimit('127.0.0.1');
    const denied=await f.rpc('tools/call',{name:'onepage_get_stage_context',arguments:{jobId:'48ae645c-78f2-467f-8d1f-8cae12cff579'}},'/api/mcp',{Authorization:''});
    assert.equal(denied.response.status,429);assert.equal(denied.response.headers.get('retry-after'),'3');assert.equal(denied.response.headers.get('x-uid-request-accepted'),'false');assert.equal(denied.packet.error.requestAccepted,false);
    assert.equal(sent[0].authorization,'');assert.equal(calls,1);
    const resource=await f.rpc('resources/read',{uri:'uid-v2://artifacts/48ae645c-78f2-467f-8d1f-8cae12cff579/'+'a'.repeat(64)},'/api/mcp',{Authorization:'Bearer unchanged'});
    assert.equal(resource.response.status,200);assert.equal(resource.response.headers.get('x-uid-onepage-backend'),'v2');
    assert.deepEqual(Buffer.from(resource.packet.result.contents[0].blob,'base64'),Buffer.from([0,255,128,0,13,10]));
    assert.equal(sent[1].authorization,'Bearer unchanged');assert.equal(calls,2);
    // V1 protocol discovery retains an independent bounded budget.
    assert.equal((await f.rpc('tools/list')).response.status,200);
    const bootstrap=await f.rpc('tools/call',{name:'compile_onepage_job',arguments:{brand:'SoulPrise'}});
    assert.equal(bootstrap.response.status,200);assert.equal(bootstrap.packet.result.isError,false);
    assert.equal(calls,2,'bootstrap is local guidance despite the exhausted legacy budget');
    for(let i=0;i<125;i++)checkRateLimit('mcp-bootstrap:127.0.0.1');
    const exhausted=await f.rpc('tools/call',{name:'compile_onepage_job',arguments:{brand:'SoulPrise'}});
    assert.equal(exhausted.response.status,429,'bootstrap has its own bounded admission');
    assert(exhausted.response.headers.get('retry-after'));
    assert.equal((await f.rpc('tools/list')).response.status,200,'bootstrap cannot consume discovery admission');
    assert.equal(calls,2);
  }finally{await f.close();}
});

test('primary rejects hostile origin/host and batched mutations before any V2 dispatch',async()=>{
  let calls=0;const f=await setup(async()=>{calls++;return Response.json({});});
  try{
    const params={name:'onepage_start',arguments:{}};
    assert.equal((await f.rpc('tools/call',params,'/api/mcp',{Origin:'https://evil.example'})).response.status,403);
    // Node fetch deliberately replaces Host, so use a raw HTTP client for DNS-rebinding validation.
    const hostileHost=await new Promise<number>((resolve,reject)=>{
      const request=httpRequest(f.origin+'/api/mcp',{method:'POST',headers:{Host:'evil.example','X-Forwarded-Host':new URL(f.origin).host,'Content-Type':'application/json'}},response=>{response.resume();resolve(response.statusCode!);});
      request.on('error',reject);request.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params}));
    });
    assert.equal(hostileHost,403);
    const batch=await fetch(f.origin+'/api/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify([{jsonrpc:'2.0',id:1,method:'tools/call',params}])});assert.equal(batch.status,400);await batch.body?.cancel();
    assert.equal(calls,0);
  }finally{await f.close();}
});
