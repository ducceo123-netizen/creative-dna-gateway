import { z } from 'zod';
import { preflightAsset } from '../uid-asset-preflight.ts';
import { V2Error } from './core.ts';
import { createEvidenceVerification, validateEvidenceVerification, type EvidenceVerification } from './evidence-verification.ts';
import type { StoredJob, ArtifactReceipt, StoredArtifact } from './store.ts';

export const UploadPurposeSchema=z.enum(['auto','evidence','output']);
type MaybePromise<T>=T|Promise<T>;
export interface RetentionStore {
  read(owner:string,id:string):MaybePromise<StoredJob>;
  putArtifact(owner:string,id:string,bytes:Buffer,mime:string):MaybePromise<ArtifactReceipt>;
  putEvidenceVerification(owner:string,id:string,proof:EvidenceVerification):MaybePromise<EvidenceVerification>;
  getEvidenceVerification(owner:string,id:string,sha256:string):MaybePromise<EvidenceVerification|undefined>;
}

/** Old clients need no new input field: before a content plan, images are
 * research inputs. Explicit output uploads remain supported for actual files.
 * Neither upload type means that the host has visually inspected the pixels. */
export async function acceptImageUpload(store:RetentionStore,owner:string,id:string,bytes:Buffer,mime:string,purpose:unknown='auto') {
  const requested=UploadPurposeSchema.parse(purpose);
  const job=await store.read(owner,id);
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>32*1024*1024)throw new V2Error('ASSET_SIZE_LIMIT','Image must contain 1 to 33554432 bytes.',413);
  const effective=requested==='auto'?(job.plan?'output':'evidence'):requested;
  if(effective==='evidence'){
    const verified=await createEvidenceVerification(job,bytes,mime);
    const stored=await store.putEvidenceVerification(owner,id,verified);
    validateEvidenceVerification(stored,job,verified.sha256);
    return {sha256:stored.sha256,byteLength:stored.byteLength,mime:stored.mime,
      retention:'verification-only',imageBytesStoredByThisUpload:false,
      width:stored.width,height:stored.height,visualInspectionPerformed:false,
      instruction:'Use this sha256 as artifactHash in inspection/reference records after actual host visual inspection. Keep the original URL or host file for viewing; this upload retains a small technical verification record, not image bytes. It does not accept research or approve QC.'};
  }
  const image=await preflightAsset(bytes);
  if('image/'+image.format!==mime)throw new V2Error('ASSET_TYPE','Declared type does not match decoded image bytes.');
  const receipt=await store.putArtifact(owner,id,bytes,mime);
  return {...receipt,retention:'output',imageBytesStoredByThisUpload:true,visualInspectionPerformed:false};
}

/** A metadata response is never substituted for image bytes or a download. */
export async function evidenceOnlyMetadata(store:RetentionStore,owner:string,id:string,sha256:string) {
  const job=await store.read(owner,id),proof=await store.getEvidenceVerification(owner,id,sha256);
  if(!proof)return undefined;
  const valid=validateEvidenceVerification(proof,job,sha256);
  return {kind:'evidence-verification',sha256:valid.sha256,byteLength:valid.byteLength,mime:valid.mime,
    width:valid.width,height:valid.height,imageBytesAvailable:false,visualInspectionPerformed:false,
    instruction:'Source-image bytes were not retained. View the original PDP/reference image or the host-local file. This metadata is technical verification only, not visual inspection. Generated deliverables require an output upload before rendering.'};
}

export async function readArtifactOrVerification(store:RetentionStore&{readArtifact(owner:string,id:string,sha256:string):MaybePromise<StoredArtifact>},owner:string,id:string,sha256:string) {
  try{return {artifact:await store.readArtifact(owner,id,sha256)};}
  catch(error){
    if(!(error instanceof V2Error)||error.code!=='NOT_FOUND')throw error;
    const verification=await evidenceOnlyMetadata(store,owner,id,sha256);
    if(!verification)throw error;
    return {verification};
  }
}
