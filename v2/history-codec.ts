/** Lossless history storage only. Current jobs and retry receipts remain plain JSON.
 * The prefix cannot collide with a legacy JSON document. No semantic rewriting,
 * history removal or canonical-rule deduplication occurs here. */
import { gzipSync, gunzipSync } from 'node:zlib';
import { hash, safeJson, V2Error } from './core.ts';

export const HISTORY_PREFIX = 'uid-v2-history-gzip/1:';
// Job payloads are bounded to 4 MiB; reserve space for server-owned identity fields.
export const MAX_HISTORY_DOCUMENT_BYTES = 4 * 1024 * 1024 + 4096;
export const MAX_HISTORY_STORAGE_BYTES = MAX_HISTORY_DOCUMENT_BYTES;
const fail = (): never => { throw new V2Error('HISTORY_INTEGRITY', 'History bytes failed bounded lossless validation.', 409); };
const bytes = (value: string) => Buffer.byteLength(value, 'utf8');

function plainDocument(document: string): string {
  if (typeof document !== 'string' || !document.length || bytes(document) > MAX_HISTORY_DOCUMENT_BYTES) fail();
  try {
    const parsed = JSON.parse(document);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail();
    safeJson(parsed, MAX_HISTORY_DOCUMENT_BYTES);
    // Stored snapshots come from JSON.stringify. Reject ambiguous duplicate keys,
    // invalid numeric representations and noncanonical lexical replacements.
    if (JSON.stringify(parsed) !== document) fail();
    return document;
  } catch { return fail(); }
}

/** Returns the exact original UTF-8 JSON string, including original key order. */
export function decodeHistoryDocument(stored: string): string {
  if (typeof stored !== 'string' || !stored.length || bytes(stored) > MAX_HISTORY_STORAGE_BYTES) fail();
  if (!stored.startsWith(HISTORY_PREFIX)) return plainDocument(stored);
  try {
    const json = stored.slice(HISTORY_PREFIX.length), envelope = JSON.parse(json);
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)
      || Object.keys(envelope).join(',') !== 'encoding,utf8Bytes,sha256,data'
      || JSON.stringify(envelope) !== json || envelope.encoding !== 'gzip'
      || !Number.isSafeInteger(envelope.utf8Bytes) || envelope.utf8Bytes < 2 || envelope.utf8Bytes > MAX_HISTORY_DOCUMENT_BYTES
      || typeof envelope.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.sha256)
      || typeof envelope.data !== 'string' || !envelope.data.length || envelope.data.length % 4 !== 0
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(envelope.data)) fail();
    const compressed = Buffer.from(envelope.data, 'base64');
    if (!compressed.length || compressed.length > MAX_HISTORY_STORAGE_BYTES || compressed.toString('base64') !== envelope.data) fail();
    const decoded = gunzipSync(compressed, { maxOutputLength: envelope.utf8Bytes });
    if (decoded.length !== envelope.utf8Bytes || hash(decoded) !== envelope.sha256) fail();
    const document = new TextDecoder('utf-8', { fatal: true }).decode(decoded);
    if (bytes(document) !== decoded.length || !Buffer.from(document, 'utf8').equals(decoded)) fail();
    return plainDocument(document);
  } catch { return fail(); }
}

/** Compression is selected only when the complete versioned envelope is smaller. */
export function encodeHistoryDocument(document: string): string {
  plainDocument(document);
  const raw = Buffer.from(document, 'utf8'), compressed = gzipSync(raw, { level: 6 });
  const encoded = HISTORY_PREFIX + JSON.stringify({ encoding: 'gzip', utf8Bytes: raw.length, sha256: hash(raw), data: compressed.toString('base64') });
  if (bytes(encoded) >= raw.length) return document;
  if (decodeHistoryDocument(encoded) !== document) fail();
  return encoded;
}
