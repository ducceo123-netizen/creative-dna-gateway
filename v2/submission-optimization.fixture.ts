// Synthetic mechanics fixtures only: no live product evidence or creative approval.
import sharp from '../tools/creative-quality/sharp.ts';
import { buildOnepagePacket } from '../supabase/functions/_shared/onepage-packet.ts';
import { attachResearch } from '../supabase/functions/_shared/product-research.ts';
import { getOnepageUiTemplate } from '../onepage-ui-template.ts';
import { SqliteStore } from './store.ts';
import { OnepageOrchestrator, type OnepageJob, type CompileInput, type JobStore, type ArtifactStore } from './orchestrator.ts';
import { OBSERVED_EXECUTION } from './rules.ts';
export const owner='synthetic:reviewer',now=()=>new Date().toISOString(),baselineCommit='87bf39d1f38eb1d0baee159b921efbd7e3aaf923';
const startInput={brand:'pawfecthouse',brief:'Synthetic structural test; never product evidence.',sourceUrl:'https://pawfecthouse.com/products/synthetic-case',sourceType:'product',idempotencyKey:'test1',capabilities:{artifactTransfer:true,imageInspection:true,videoPlayback:false}};
export async function canonical(input:CompileInput):Promise<any>{
 const p:any=await buildOnepagePacket({brand:{slug:'pawfecthouse'},branch:{slug:'onepage-system',version:'synthetic',content_md:'Synthetic fixture only.'}});
 p.execution=[...OBSERVED_EXECUTION];p.creative_quality_contract={status:'COMPILED',errors:[],revision:'synthetic:1',rules:[{id:'synthetic.rule',instruction:'Synthetic instruction only.',key:'test',category:'workflow',value:'HARD',scope:{brands:['pawfecthouse']},sources:[{locator:'synthetic'}]}],references:[]};
 p.resolved={brand:'pawfecthouse',branch:'onepage-system'};p.quality_execution_guard={status:'READY'};p.template_policy_compatibility={status:'COMPATIBLE'};
 p.packaging_contract.status='READY_AFTER_QA_AND_FINAL_OUTCOME_REVIEW';
 p.ui_mapping_templates={gtk:getOnepageUiTemplate(),faq:getOnepageUiTemplate(getOnepageUiTemplate().variants.faq)};p.ui_mapping_template=p.ui_mapping_templates.gtk;
 return attachResearch(p,{source_url:input.source_url,source_type:input.source_type,research:input.research,require_pdp_coverage:true});
}
export function research(mode:'gtk'|'faq'='gtk'):any{
 const url=startInput.sourceUrl,products=[{id:'p1',url,variant:'selected'}];
 const sources=[{id:'s1',url,kind:'target_pdp',status:'inspected',observed_at:now(),product_ids:['p1'],match:'exact',product_versions:{p1:'selected'},excerpts:['Synthetic source observation.'],sections:['description','specifications','options','care_use'].map(name=>({name,status:'inspected',note:'Synthetic observed section.'})),pdp_coverage:{schema_version:'uid-pdp-coverage/1',inventory_complete:true,enumeration_note:'Synthetic exact enumeration only.',gallery:{discovered_count:1,items:[{id:'art1',url:'https://cdn.shopify.com/synthetic.png',position:1,kind:'image',variant:'selected',status:'inspected',method:'image_view',observation:'Synthetic fixture pixel inspection only.'}]},details:{discovered_count:1,items:[{id:'detail',label:'Specs',variant:'selected',status:'inspected',method:'source_text',observation:'Synthetic specifications.'}]}}}];
 const claims=['material','fit','care'].map(id=>({id,text:`Synthetic ${id} fact.`,kind:'product_fact',scope:'sku',product_ids:['p1'],source_ids:['s1'],evidence_items:[{source_id:'s1',item_id:'detail'}],qualified:false}));
 return {schema_version:'uid-product-research/1',scope:{source_url:url,source_type:'product',products,inventory_complete:true,coverage_note:'Synthetic scope only.'},sources,claims,coverage:['target_pdp','target_reviews','marketplace','competitor','supplier'].map(category=>({category,status:category==='target_pdp'?'inspected':'not_found',source_ids:category==='target_pdp'?['s1']:[],notes:'Synthetic test; no live source claim.'})),pinterest_research:{schema_version:'pinterest-visual-research/1',scope:{source_url:url,product:'case',theme_topic:'synthetic',market:'US'},searches:[{query:'Synthetic query only',observed_at:now(),status:'blocked',limitations:['Synthetic unavailable fixture.']}],references:[]},reddit_research:{schema_version:'reddit-customer-research/1',scope:{source_url:url,product:'case',buyer:'unknown',recipient:'unknown',occasion:'unknown',market:'US'},searches:[{id:'r1',query:'Synthetic query only',observed_at:now(),status:'blocked',sort_order:'unknown',filters:[],threads_inspected:0,comments_inspected:0,limitations:['Synthetic unavailable fixture.']}],observations:[],insights:[]},analysis:{unknowns:[],conflicts:[],insights:claims.map(c=>({concern:`How does ${c.id} affect my choice?`,implication:`Consider the verified ${c.id} before choosing.`,claim_ids:[c.id],section:mode})),insight_value:{schema_version:'uid-onepage-insight-value/1',baseline_note:'Synthetic comparison with existing content; not a real creative review.',existing_content:[],candidates:[]},content_plan:{schema_version:'uid-onepage-content-plan/1',banner:{product_keyword:'Travel Case',keyword_source_ids:['s1'],desktop_title:'Travel Case',mobile_title:'Travel Case',desktop_support:'Synthetic supported statement.',mobile_support:'',subtitle:''},post_story:{mode,rationale:'Three practical facts benefit from short visual explanations grounded in the inspected sources.',alternative_rejected_reason:'Other mode would repeat these practical notes without resolving additional operational uncertainty.',source_ids:['s1'],insight_indexes:mode==='gtk'?[0,1,2]:[0,1]},details:{anchor_product_id:'p1',items:claims.map((c,i)=>({slot:`detail_0${i+1}`,claim_ids:[c.id],visible_proof:`Closeup proving synthetic ${c.id} at the circular crop.`}))}}}};
}
function copy(mode:'gtk'|'faq'){
 const v=Object.fromEntries(Array.from({length:mode==='gtk'?13:10},(_,i)=>String(i+1).padStart(2,'0')).flatMap(n=>[[`title_${n}`,`Synthetic title ${n}`],[`description_${n}`,`Synthetic evidence copy ${n}`]]));
 return mode==='gtk'?v:{...v,faq_heading:'Synthetic questions',faq_question_01:'Material?',faq_answer_01:'Synthetic material.',faq_question_02:'Fit?',faq_answer_02:'Synthetic fit.'};
}
export async function setup(path=':memory:',compile=canonical,input:unknown=startInput,asyncStorage=false){
 const store=new SqliteStore(path),storageCalls:string[]=[];let pending=0;
 const delayed=async<T>(name:string,operation:()=>T):Promise<T>=>{pending++;try{await new Promise<void>(resolve=>setImmediate(resolve));const result=operation();await new Promise<void>(resolve=>setImmediate(resolve));storageCalls.push(name);return result;}finally{pending--;}};
 const jobs:JobStore=asyncStorage?{
  findByKey:(...a)=>delayed('findByKey',()=>store.findByKey(...a)),create:(...a)=>delayed('create',()=>store.create(...a)),read:(...a)=>delayed('read',()=>store.read(...a)),update:(...a)=>delayed('update',()=>store.update(...a)),
  acquireLease:(...a)=>delayed('acquireLease',()=>store.acquireLease(...a)),assertLease:(...a)=>delayed('assertLease',()=>store.assertLease(...a)),releaseLease:(...a)=>delayed('releaseLease',()=>store.releaseLease(...a)),
 }:store;
 const artifacts:ArtifactStore=asyncStorage?{get:(...a)=>delayed('getArtifact',()=>store.getArtifact(...a)),put:(...a)=>delayed('putArtifact',()=>store.putArtifact(...a))}:{get:(...a)=>store.getArtifact(...a),put:(...a)=>store.putArtifact(...a)};
 const orchestrator=new OnepageOrchestrator({store:jobs,compile,baselineCommit,artifacts});
 const id=(await orchestrator.start(owner,input)).jobId,read=()=>store.read(owner,id) as OnepageJob,rev=()=>read().storageRevision;
 return {store,orchestrator,id,read,rev,storageCalls,pending:()=>pending};
}
type Fixture=Awaited<ReturnType<typeof setup>>;
export async function submitResearch(f:Fixture,mode:'gtk'|'faq'='gtk'){
 const bytes=await sharp({create:{width:80,height:80,channels:3,background:'#779944'}}).png().toBuffer(),asset=f.store.putArtifact(owner,f.id,bytes,'image/png');
 const r=research(mode),inspections=[{id:'i1',sourceId:'s1',itemId:'art1',artifactHash:asset.sha256,method:'host_pixels',observations:'Synthetic pixel receipt for mechanical tests only.',inspectedAt:now()}],references=[{id:'clipo-attempt',kind:'clipo',status:'unavailable',observations:'Synthetic access limitation, not real discovery.',permission:'not accessed',observedAt:now()},{id:'human-attempt',kind:'human_realism',status:'not_applicable',observations:'Synthetic still-life scenario has no human scenes.',permission:'not accessed',observedAt:now()}];
 await f.orchestrator.submitResearch(owner,f.id,f.rev(),{research:r,inspections,references});return {r,asset,inspections,references};
}
export function planFor(j:OnepageJob,mode:'gtk'|'faq'='gtk'){return {mode,copy:copy(mode),allocation:Object.fromEntries(j.snapshot.packet.assets.filter((a:any)=>a.slot!=='ui_mapping_preview'&&(mode==='gtk'||!a.condition)).map((a:any)=>[a.slot,{productId:'p1',variant:'selected',artworkEvidenceId:'art1',containsHumans:false,sourceIds:['s1']}]))};}
