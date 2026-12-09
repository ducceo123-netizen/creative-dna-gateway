/** Read-only access to an existing verified render. No image generation, remote
 * fetch, database mutation, template rewrite or arbitrary HTML execution. */
import { isDeepStrictEqual } from 'node:util';
import { bindOnepageUiTemplate, getOnepageUiTemplate } from '../onepage-ui-template.ts';
import { hash, safeJson, V2Error } from './core.ts';
import { deliverySlots } from './delivery.ts';
import { readStoredZip, MAX_ZIP_ARCHIVE_BYTES } from './delivery-zip.ts';
import type { StoredJob } from './store.ts';
import type { PreviewIdentity } from './preview-review.ts';

export interface PreviewStore {
  read(owner:string,jobId:string):StoredJob|Promise<StoredJob>;
  getArtifact(owner:string,jobId:string,sha256:string):Buffer|Promise<Buffer>;
}
export interface CurrentPreview {
  readonly manifest:Readonly<Record<string,any>>;
  readonly previewIdentity:Readonly<PreviewIdentity>;
  readonly templateAssetBindings:Readonly<Record<string,string>>;
  readonly brand:'pawfecthouse'|'giftsoul'|'soulprise';
  readonly canonicalHtml:string;
  readonly css:string;
  readonly paths:readonly string[];
  /** Exact allowlist only, and a private copy on every read. */
  readFile(path:string):Buffer;
}
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const positive=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0;
const record=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const invalid=():never=>{throw new V2Error('PREVIEW_INVALID','The stored preview failed current identity or file verification.',409);};
const stale=():never=>{throw new V2Error('PREVIEW_STALE','This preview is no longer the current rendered result. Reload the current job.',409);};
const stable=(v:unknown):string=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable((v as any)[k])).join(',')+'}':JSON.stringify(v);
function freeze<T>(value:T):T {if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
function current(job:StoredJob,owner:string,id:string,inputHash:string) {
  if(job.owner!==owner||job.jobId!==id||!Number.isFinite(Date.parse(job.expiresAt))||Date.parse(job.expiresAt)<=Date.now())throw new V2Error('NOT_FOUND','Job not found or expired.',404);
  if(job.state==='CANCELLED')throw new V2Error('CANCELLED','Cancelled jobs do not expose a live preview.',409);
  if(!['READY','BLOCKED','RETRYABLE','COMPLETE'].includes(job.state)||!Number.isSafeInteger(job.storageRevision)||job.storageRevision<0||!positive(job.contentRevision))return invalid();
  const r=job.render,p=job.plan,packet=job.snapshot?.packet;
  if(!r||!p||!packet)throw new V2Error('PREVIEW_NOT_READY','No current rendered preview is available.',409);
  if(r.inputHash!==inputHash||r.contentRevision!==job.contentRevision||r.previewBundle?.inputHash!==inputHash||r.previewBundle?.contentRevision!==job.contentRevision)return stale();
  if(!['pawfecthouse','giftsoul','soulprise'].includes(job.input?.brand)||!['gtk','faq'].includes(p.mode)||!record(p.copy)||!digest(job.planHash)||job.planHash!==hash(p)
    ||r.schemaVersion!=='uid.v2.render/1'||!digest(r.boundHtmlHash)||typeof r.html!=='string'||hash(r.html)!==r.boundHtmlHash||typeof r.css!=='string'
    ||!digest(r.previewBundle?.sha256)||!positive(r.previewBundle?.byteLength)||r.previewBundle.byteLength>MAX_ZIP_ARCHIVE_BYTES||r.previewBundle.mime!=='application/zip'
    ||r.previewBundle.boundHtmlHash!==r.boundHtmlHash||r.htmlArtifact?.sha256!==hash(r.html)||r.htmlArtifact?.mime!=='text/html'||r.htmlArtifact?.byteLength!==Buffer.byteLength(r.html)
    ||r.cssArtifact?.sha256!==hash(r.css)||r.cssArtifact?.mime!=='text/css'||r.cssArtifact?.byteLength!==Buffer.byteLength(r.css))return invalid();
  const slots=deliverySlots(packet,p.mode),assetHashes=Object.fromEntries(slots.map(s=>{
    const a=job.assets?.[s.slot];if(!a||!digest(a.sha256)||a.planHash!==job.planHash||!positive(a.contentRevision)||a.contentRevision>job.contentRevision)return invalid();return [s.slot,a.sha256];
  }));
  if(!record(job.assets)||Object.keys(job.assets).length!==slots.length||packet.template_policy_compatibility?.status!=='COMPATIBLE')return invalid();
  const pinned=packet.ui_mapping_templates?.[p.mode],aliases=packet.template_asset_bindings;
  if(!pinned||typeof pinned.version!=='string'||!digest(pinned.sha256?.html)||!digest(pinned.sha256?.css)||!record(aliases))return invalid();
  const local=getOnepageUiTemplate(pinned.version,'source') as ReturnType<typeof getOnepageUiTemplate>&{html:string;css:string};
  if(local.post_story_section!==p.mode||!isDeepStrictEqual(local.sha256,pinned.sha256)||hash(local.html)!==pinned.sha256.html||hash(local.css)!==pinned.sha256.css
    ||!isDeepStrictEqual(local.asset_slots,pinned.asset_slots)||!isDeepStrictEqual(local.text_slots,pinned.text_slots)||r.templateVersion!==pinned.version||!isDeepStrictEqual(r.templateHashes,{html:pinned.sha256.html,css:pinned.sha256.css}))return invalid();
  const assetMappings=Object.fromEntries(slots.map(s=>[s.slot,'assets/'+assetHashes[s.slot]+'.webp'])),bindings:Record<string,string>={};
  for(const slot of local.asset_slots){const canonical=Object.hasOwn(aliases,slot)?aliases[slot]:slot;if(typeof canonical!=='string'||!Object.hasOwn(assetMappings,canonical))return invalid();bindings[slot]=assetMappings[canonical];}
  const faqCount=p.mode==='faq'?job.research?.analysis?.content_plan?.post_story?.insight_indexes?.length:undefined;
  const bound=bindOnepageUiTemplate(pinned.version,{text:p.copy,assets:bindings,...(p.mode==='faq'?{faq_count:faqCount}:{})});
  if(bound.html!==r.html||bound.css!==r.css)return invalid();
  const calculated=hash(stable({revision:job.contentRevision,mode:p.mode,templateVersion:pinned.version,templateHashes:pinned.sha256,text:p.copy,faqCount:faqCount??null,assets:assetHashes,aliases,slots}));
  if(calculated!==inputHash)return invalid();
  const identity:PreviewIdentity={jobId:id,contentRevision:job.contentRevision,inputHash,boundHtmlHash:r.boundHtmlHash,templateVersion:pinned.version,assetHashes,text:p.copy};
  const guard=hash({owner,id,revision:job.storageRevision,expiresAt:job.expiresAt,brand:job.input.brand,identity,planHash:job.planHash,render:r,snapshotHash:job.snapshot.hash,aliases,template:pinned});
  return {job,r,p,pinned,aliases,assetMappings,identity,guard};
}
type Checked=ReturnType<typeof current>;
type Cached={guard:string;until:number;size:number;manifest:Record<string,any>;files:Map<string,Buffer>};
function validateArchive(bytes:Buffer,c:Checked):Cached {
  if(!Buffer.isBuffer(bytes)||bytes.length!==c.r.previewBundle.byteLength||hash(bytes)!==c.r.previewBundle.sha256)return invalid();
  const entries=readStoredZip(bytes),files=new Map(entries.map(e=>[e.name,e.bytes]));
  const manifestBytes=files.get('preview-manifest.json');if(!manifestBytes||manifestBytes.length>1024*1024)return invalid();
  const manifest=safeJson(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes)),1024*1024);
  if(!record(manifest)||manifest.schemaVersion!=='uid.v2.preview-bundle/1'||manifest.status!=='TECHNICAL_PREVIEW_ONLY'||manifest.visualQcPerformedByServer!==false
    ||Object.entries(c.identity).some(([key,value])=>!isDeepStrictEqual(manifest[key],value))||!isDeepStrictEqual(manifest.assetMappings,c.assetMappings)
    ||!isDeepStrictEqual(manifest.templateHashes,c.r.templateHashes)||!isDeepStrictEqual(manifest.templateAssetBindings,c.aliases)
    ||manifest.desktopHash!==c.r.desktop?.sha256||manifest.mobileHash!==c.r.mobile?.sha256||!digest(manifest.desktopHash)||!digest(manifest.mobileHash)
    ||manifest.feedback?.mode!=='COPY_PROMPT_ONLY'||manifest.feedback?.automaticSubmission!==false||manifest.feedback?.approval!==false||manifest.feedback?.training!==false||manifest.feedback?.publishing!==false)return invalid();
  const expected=new Set(['index.html','styles.css','review.html','desktop.png','mobile.png',...Object.values(c.assetMappings)]);
  if(files.size!==expected.size+1||entries.some(e=>e.name!=='preview-manifest.json'&&!expected.has(e.name))||!Array.isArray(manifest.files)||manifest.files.length!==expected.size)return invalid();
  const listed=new Set<string>();for(const f of manifest.files){if(!record(f)||typeof f.path!=='string'||!expected.has(f.path)||listed.has(f.path)||!digest(f.sha256)||!positive(f.byteLength))return invalid();listed.add(f.path);const file=files.get(f.path);if(!file||file.length!==f.byteLength||hash(file)!==f.sha256)return invalid();}
  if(!files.get('index.html')?.equals(Buffer.from(c.r.html))||!files.get('styles.css')?.equals(Buffer.from(c.r.css))||hash(files.get('desktop.png'))!==manifest.desktopHash||hash(files.get('mobile.png'))!==manifest.mobileHash)return invalid();
  for(const [slot,path]of Object.entries(c.assetMappings)){if(hash(files.get(path))!==c.identity.assetHashes[slot])return invalid();}
  // The old offline review wrapper is verified as archive content, never exposed
  // for execution. The route creates its own reviewed live wrapper.
  const exposed=new Map([...files].filter(([path])=>path==='index.html'||path==='styles.css'||/^assets\/[a-f0-9]{64}\.webp$/.test(path)));
  const size=Buffer.byteLength(JSON.stringify(manifest))+[...exposed.values()].reduce((n,b)=>n+b.length,0);
  return {guard:c.guard,until:0,size,manifest,files:exposed};
}
function expose(c:Checked,cached:Cached):CurrentPreview {
  const paths=Object.freeze([...cached.files.keys()]);
  return Object.freeze({manifest:freeze(structuredClone(cached.manifest)),previewIdentity:freeze(structuredClone(c.identity)),templateAssetBindings:freeze(structuredClone(c.aliases)),brand:c.job.input.brand,
    canonicalHtml:c.r.html,css:c.r.css,paths,readFile(path:string){const bytes=typeof path==='string'?cached.files.get(path):undefined;if(!bytes)throw new V2Error('PREVIEW_FILE_NOT_FOUND','File is not part of this verified preview.',404);return Buffer.from(bytes);}});
}
/** Cache immutable verified files only. Every request first authorizes the live
 * job, validates its current render, and binds owner/job/revision/bundle identity.
 * Total retained cache bytes never exceed32MiB; oversized previews remain uncached. */
export function createPreviewLoader(options:{maxBytes?:number;maxEntries?:number;ttlMs?:number;now?:()=>number}={}) {
  const maxBytes=options.maxBytes??32*1024*1024,maxEntries=options.maxEntries??8,ttlMs=options.ttlMs??300_000,now=options.now??Date.now;
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>32*1024*1024||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>16||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>300_000)throw new V2Error('PREVIEW_CACHE_LIMIT','Invalid preview cache limits.');
  const cache=new Map<string,Cached>(),stores=new WeakMap<object,number>(),pending=new Map<string,Promise<Cached>>();let nextStore=0,total=0,pendingBytes=0;
  const remove=(key:string)=>{const entry=cache.get(key);if(entry){total-=entry.size;cache.delete(key);}};
  return async function loadCurrentPreview(store:PreviewStore,owner:string,id:string,inputHash:string):Promise<CurrentPreview>{
    if(!digest(inputHash))return stale();
    let c:Checked;try{c=current(structuredClone(await store.read(owner,id)),owner,id,inputHash);}catch(error){if(error instanceof V2Error)throw error;return invalid();}
    for(const [key,value]of cache)if(value.until<=now())remove(key);
    if(!stores.has(store))stores.set(store,++nextStore);const key=hash([stores.get(store),owner,id,c.guard]);
    const hit=cache.get(key);if(hit){cache.delete(key);cache.set(key,hit);return expose(c,hit);}
    let work=pending.get(key);
    if(!work){
      const expectedBytes=c.r.previewBundle.byteLength;
      // Coalesce this exact owner/job/revision only. Permit one bounded oversized
      // bundle, otherwise cap distinct in-flight archive bytes at32MiB.
      if(pending.size>=8||(pendingBytes>0&&pendingBytes+expectedBytes>32*1024*1024))throw new V2Error('PREVIEW_BUSY','Preview verification is busy. Retry the same read shortly.',503);
      pendingBytes+=expectedBytes;
      work=(async()=>{try{return validateArchive(await store.getArtifact(owner,id,c.r.previewBundle.sha256),c);}catch(error){if(error instanceof V2Error)throw error;return invalid();}})();
      pending.set(key,work);
      const active=work;void work.finally(()=>{if(pending.get(key)===active){pending.delete(key);pendingBytes-=expectedBytes;}}).catch(()=>{});
    }
    const value=await work;
    // A revision during archive retrieval must not be served as current.
    let fresh:Checked;try{fresh=current(structuredClone(await store.read(owner,id)),owner,id,inputHash);}catch(error){if(error instanceof V2Error)throw error;return invalid();}if(fresh.guard!==c.guard)return stale();
    if(value.size<=maxBytes&&!cache.has(key)){while(cache.size>=maxEntries||total+value.size>maxBytes)remove(cache.keys().next().value!);value.until=now()+ttlMs;cache.set(key,value);total+=value.size;}
    return expose(c,value);
  };
}
export const loadCurrentPreview=createPreviewLoader();
