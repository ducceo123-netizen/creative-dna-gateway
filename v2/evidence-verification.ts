/** Technical evidence only. Decode transient bytes; retain no image or visual verdict. */
import { ASSET_LIMITS, preflightAsset } from '../uid-asset-preflight.ts';
import { boundedId, V2Error } from './core.ts';
import type { StoredJob } from './store.ts';

export const EVIDENCE_VERIFICATION_SCHEMA = 'uid-v2.evidence-verification/1' as const;
export const EVIDENCE_VALIDATOR_VERSION = 'uid-v2.full-image-decode/1' as const;
export interface EvidenceVerification {
  schemaVersion: typeof EVIDENCE_VERIFICATION_SCHEMA;
  owner: string;
  jobId: string;
  sha256: string;
  byteLength: number;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  validatedAt: string;
  expiresAt: string;
  validatorVersion: typeof EVIDENCE_VALIDATOR_VERSION;
  bytesRetained: false;
  visualInspectionPerformed: false;
}
const keys: (keyof EvidenceVerification)[] = ['schemaVersion','owner','jobId','sha256','byteLength','mime','width','height','validatedAt','expiresAt','validatorVersion','bytesRetained','visualInspectionPerformed'];
const mimeTypes = new Set(['image/png','image/jpeg','image/webp']);
const shaPattern = /^[a-f0-9]{64}$/;
const invalid = (): never => { throw new V2Error('EVIDENCE_VERIFICATION_INVALID', 'Evidence verification is invalid, mismatched or expired.', 409); };
function isoTime(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return invalid();
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) return invalid();
  return time;
}
function jobTimes(job: StoredJob) {
  try { boundedId(job.owner, 'principal'); boundedId(job.jobId, 'job'); } catch { return invalid(); }
  const created = isoTime(job.createdAt), expires = isoTime(job.expiresAt), now = Date.now();
  if (created > now || expires <= now || expires <= created) return invalid();
  return { created, expires, now };
}

/** Use only for a server-created record read from the owner-bound evidence store.
 * Shape validation is not a signature and must never accept a client-provided proof
 * in place of the actual byte-validation upload path. */
export function validateEvidenceVerification(value: unknown, job: StoredJob, expectedHash: string): EvidenceVerification {
  const times = jobTimes(job);
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || keys.some(key => !descriptors[key] || !descriptors[key].enumerable || !Object.hasOwn(descriptors[key], 'value'))) return invalid();
  const proof = Object.fromEntries(keys.map(key => [key, descriptors[key].value])) as unknown as EvidenceVerification;
  if (typeof expectedHash !== 'string' || !shaPattern.test(expectedHash) || proof.schemaVersion !== EVIDENCE_VERIFICATION_SCHEMA
    || proof.validatorVersion !== EVIDENCE_VALIDATOR_VERSION || proof.owner !== job.owner || proof.jobId !== job.jobId
    || typeof proof.sha256 !== 'string' || !shaPattern.test(proof.sha256) || proof.sha256 !== expectedHash
    || !Number.isSafeInteger(proof.byteLength) || proof.byteLength < 1 || proof.byteLength > ASSET_LIMITS.bytes
    || !mimeTypes.has(proof.mime) || !Number.isSafeInteger(proof.width) || !Number.isSafeInteger(proof.height)
    || proof.width < 1 || proof.height < 1 || proof.width * proof.height > ASSET_LIMITS.pixels
    || proof.expiresAt !== job.expiresAt || proof.bytesRetained !== false || proof.visualInspectionPerformed !== false) return invalid();
  const validated = isoTime(proof.validatedAt);
  if (validated < times.created || validated > times.now || validated >= times.expires) return invalid();
  return proof;
}

/** No caller hash is accepted. The preflight computes SHA256 and forces a full,
 * bounded pixel decode. The caller must also discard its original request buffer. */
export async function createEvidenceVerification(job: StoredJob, bytes: Buffer, mime: string): Promise<EvidenceVerification> {
  jobTimes(job);
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > ASSET_LIMITS.bytes || !mimeTypes.has(mime)) {
    throw new V2Error('EVIDENCE_BYTES_INVALID', 'Supply bounded actual PNG, JPEG or WebP evidence bytes.', 422);
  }
  // Do not let mutation of the request buffer race hashing against decoding.
  const transient = Buffer.from(bytes);
  try {
    const result = await preflightAsset(transient);
    if ('image/' + result.format !== mime) throw new V2Error('ASSET_TYPE', 'Declared image type does not match decoded evidence bytes.', 422);
    if (result.decode !== 'FULL_PIXEL_DECODE_PASSED' || result.status !== 'TECHNICAL_CHECKS_PASSED_NOT_VISUAL_QC') throw new Error('DECODE_INCOMPLETE');
    return validateEvidenceVerification({
      schemaVersion: EVIDENCE_VERIFICATION_SCHEMA, owner: job.owner, jobId: job.jobId,
      sha256: result.sha256, byteLength: result.byte_length, mime,
      width: result.width, height: result.height, validatedAt: new Date().toISOString(), expiresAt: job.expiresAt,
      validatorVersion: EVIDENCE_VALIDATOR_VERSION, bytesRetained: false, visualInspectionPerformed: false,
    }, job, result.sha256);
  } catch (error) {
    if (error instanceof V2Error) throw error;
    throw new V2Error('EVIDENCE_BYTES_INVALID', 'Evidence bytes failed full image decoding or declared-type verification.', 422);
  } finally { transient.fill(0); }
}

/** Call after both records are validated. A retry may have a later decode time;
 * technical identity and job expiry must otherwise be exactly unchanged. */
export function sameEvidenceTechnicalFields(a: EvidenceVerification, b: EvidenceVerification): boolean {
  return keys.filter(key => key !== 'validatedAt').every(key => a[key] === b[key]);
}
