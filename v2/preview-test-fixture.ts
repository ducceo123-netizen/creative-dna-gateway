import sharp from '../tools/creative-quality/sharp.ts';
import { buildOnepagePacket } from '../supabase/functions/_shared/onepage-packet.ts';
import { getOnepageUiTemplate } from '../onepage-ui-template.ts';
import { createPreviewBundle, deliverySlots, renderOnepage, type DeliveryInput } from './delivery.ts';
import { hash } from './core.ts';
import type { StoredJob } from './store.ts';

/** Real local Chromium render of synthetic materials. No source research,
 * subjective visual inspection, approval or creative parity is claimed. */
export async function createSyntheticPreviewFixture(mode:'gtk'|'faq'='gtk', identity?:Pick<StoredJob,'jobId'|'owner'|'storageRevision'|'createdAt'|'updatedAt'|'expiresAt'>) {
 const uuid=identity?.jobId??'41a04f74-7925-4788-9867-3467fe9b9493';
 const packet:Record<string,any>=await buildOnepagePacket({brand:{slug:'pawfecthouse'},branch:{slug:'onepage-system',version:'synthetic',content_md:'Synthetic mechanical preview fixture.'}});
 const gtk=getOnepageUiTemplate(),faq=getOnepageUiTemplate(gtk.variants.faq);packet.ui_mapping_templates={gtk,faq};packet.template_policy_compatibility={status:'COMPATIBLE'};
 const t=packet.ui_mapping_templates[mode],textSlots=mode==='faq'?[...t.text_slots.filter((s:string)=>!/^faq_(question|answer)_/.test(s)),...['01','02','03'].flatMap(n=>['faq_question_'+n,'faq_answer_'+n])]:t.text_slots;
 const assets:DeliveryInput['assets']={};for(const [i,s]of deliverySlots(packet,mode).entries()){const d=/^(\d+)x(\d+)$/.exec(s.size),bytes=await sharp({create:{width:d?Number(d[1]):600,height:d?Number(d[2]):600,channels:4,background:{r:50+i*7,g:115,b:170,alpha:1}}}).webp({lossless:true}).toBuffer();assets[s.slot]={bytes,sha256:hash(bytes),revision:1};}
 const input:DeliveryInput={packet,mode,text:Object.fromEntries(textSlots.map((s:string)=>[s,s.startsWith('title_')?'Synthetic Test':'Synthetic layout validation only.'])),assets,contentRevision:1,...(mode==='faq'?{faqCount:3}:{})};
 const rendered=await renderOnepage(input),bundle=await createPreviewBundle(input,rendered,{jobId:uuid,contentRevision:1}),plan={mode,copy:input.text,allocation:{}},planHash=hash(plan),now=Date.now();
 const job:StoredJob={jobId:uuid,owner:'preview-owner',storageRevision:10,createdAt:new Date(now-1000).toISOString(),updatedAt:new Date(now).toISOString(),expiresAt:new Date(now+3600_000).toISOString(),input:{brand:'pawfecthouse'},state:'BLOCKED',contentRevision:1,snapshot:{packet,hash:hash(packet)},plan,planHash,
  research:{analysis:{content_plan:{post_story:{insight_indexes:[0,1,2]}}}},assets:Object.fromEntries(Object.entries(assets).map(([slot,a])=>[slot,{sha256:a.sha256,planHash,contentRevision:1}])),
  render:{...rendered,desktop:{...rendered.desktop,bytes:undefined},mobile:{...rendered.mobile,bytes:undefined},htmlArtifact:{sha256:hash(rendered.html),byteLength:Buffer.byteLength(rendered.html),mime:'text/html'},cssArtifact:{sha256:hash(rendered.css),byteLength:Buffer.byteLength(rendered.css),mime:'text/css'},previewBundle:{sha256:hash(bundle.zip),byteLength:bundle.zip.length,mime:'application/zip',inputHash:rendered.inputHash,contentRevision:1,boundHtmlHash:rendered.boundHtmlHash}}};
 if(identity)Object.assign(job,identity);
 return {job,zip:bundle.zip};
}
