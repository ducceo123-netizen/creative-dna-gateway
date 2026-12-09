/** Offline, target-only administrator maintenance. NEVER imported by the server.
 * No runtime privilege expansion; the caller must verify the isolated connection.
 * A complete fsynced local backup is required before the atomic conversion.
 */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { PgClientLike } from './postgres-store.ts';
import type { StoredJob } from './store.ts';
import { createEvidenceVerification, validateEvidenceVerification, sameEvidenceTechnicalFields, type EvidenceVerification } from './evidence-verification.ts';

export const EVIDENCE_MAINTENANCE_TARGET = Object.freeze({
  projectRef: 'muyyitsvkkjzjojetynr', owner: 'public-v2-sandbox', jobId: 'de68f47f-5dc7-4f07-a39b-ceb575c18d6a',
});
export const MAINTENANCE_LIMITS = Object.freeze({ rows: 150, totalBytes: 128 * 1024 * 1024, imageBytes: 32 * 1024 * 1024, hashBatchBytes: 8 * 1024 * 1024, manifestBytes: 1024 * 1024, transactionMs: 60_000 });
const T = EVIDENCE_MAINTENANCE_TARGET;
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
const integer = (value: unknown): number => { const n = Number(value); if (!Number.isSafeInteger(n) || n < 0) return fail('INVALID_AGGREGATE'); return n; };
const hex = /^[a-f0-9]{64}$/;
type Query = Pick<PgClientLike, 'query'>;
interface Entry { sha256: string; byteLength: number; mime: string; proof: EvidenceVerification; priorProofDocument: string | null }
export interface EvidenceMaintenanceManifest {
  schemaVersion: 'uid.v2.target-evidence-backup/1'; projectRef: string; owner: string; jobId: string;
  revision: number; jobDocumentHash: string; createdAt: string; expiresAt: string; observedAt: string;
  entries: Entry[]; totalBytes: number; proofBytes: number;
}
interface JobRow { record: StoredJob; document: string; revision: number }

/** Reject symlinks in every existing component, including parent directories. */
export async function assertPrivateDirectory(directory: string): Promise<void> {
  if (!isAbsolute(directory) || resolve(directory) !== directory) fail('ABSOLUTE_BACKUP_PATH_REQUIRED');
  let current = parse(directory).root;
  for (const part of directory.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part); const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('BACKUP_DIRECTORY_SYMLINK_OR_TYPE');
  }
  if (((await lstat(directory)).mode & 0o777) !== 0o700) fail('BACKUP_DIRECTORY_MUST_BE_PRIVATE');
}
async function syncDirectory(directory: string) { const fd = await open(directory, constants.O_RDONLY | constants.O_NOFOLLOW); try { await fd.sync(); } finally { await fd.close(); } }
async function privateWrite(path: string, bytes: Buffer | string) {
  const fd = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await fd.writeFile(bytes); await fd.sync(); } finally { await fd.close(); }
  await syncDirectory(dirname(path));
}
async function privateRead(path: string, max: number): Promise<Buffer> {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const stat = await fd.stat(); if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.size > max) fail('PRIVATE_BACKUP_FILE_REQUIRED'); return await fd.readFile(); } finally { await fd.close(); }
}

export async function assertEvidenceMaintenanceSchema(client: Query, requireProofTable = true): Promise<boolean> {
  const role = (await client.query("SELECT current_user name,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
  if (role?.name !== 'postgres' || role.rolbypassrls !== true) fail('WRONG_MAINTENANCE_ROLE');
  const tables = (await client.query("SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,r.rolname owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='uid_brands_v2' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname")).rows;
  const hasProof = tables.some(r => r.relname === 'evidence_verifications');
  const expected = ['artifacts', ...(hasProof ? ['evidence_verifications'] : []), 'history', 'jobs', 'leases', 'receipts', 'store_usage', 'telemetry'];
  if ((requireProofTable && !hasProof) || JSON.stringify(tables.map(r => r.relname)) !== JSON.stringify(expected)
    || tables.some(r => r.owner !== 'postgres' || (r.relname !== 'store_usage' && (!r.relrowsecurity || !r.relforcerowsecurity)))) fail('UNEXPECTED_MAINTENANCE_SCHEMA');
  const guards = (await client.query(`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='uid_task_private') legacy,
    EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')) public_tables,
    EXISTS(SELECT 1 FROM pg_roles WHERE rolname='uid_brands_v2_app' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) privileged,
    EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='uid_brands_v2_app') inherited,
    has_table_privilege('uid_brands_v2_app','uid_brands_v2.history','UPDATE,DELETE') history_mutable,
    has_table_privilege('uid_brands_v2_app','uid_brands_v2.artifacts','UPDATE,DELETE') artifacts_mutable`)).rows[0];
  if (!guards || Object.values(guards).some(Boolean)) fail('MAINTENANCE_ISOLATION_GUARD');
  if (hasProof) { const p = (await client.query("SELECT has_table_privilege('uid_brands_v2_app','uid_brands_v2.evidence_verifications','UPDATE,DELETE') mutable,has_table_privilege('uid_brands_v2_app','uid_brands_v2.evidence_verifications','SELECT') readable,has_table_privilege('uid_brands_v2_app','uid_brands_v2.evidence_verifications','INSERT') insertable")).rows[0]; if (!p || p.mutable || !p.readable || !p.insertable) fail('PROOF_PRIVILEGES_INVALID'); }
  return hasProof;
}

export async function evidenceMaintenanceQuota(client: Query, hasProof = true) {
  const row = (await client.query(`SELECT bytes tracked,
    (SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.jobs)
    +(SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.history)
    +(SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.receipts)
    +(SELECT coalesce(sum(octet_length(bytes)),0) FROM uid_brands_v2.artifacts)
    ${hasProof ? '+(SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.evidence_verifications)' : ''}
    +(SELECT coalesce(sum(octet_length(event)),0) FROM uid_brands_v2.telemetry) actual
    FROM uid_brands_v2.store_usage WHERE singleton`)).rows[0];
  if (!row || integer(row.tracked) !== integer(row.actual) || integer(row.actual) > MAINTENANCE_LIMITS.totalBytes) fail('QUOTA_ACCOUNTING_MISMATCH');
  return { tracked: integer(row.tracked), actual: integer(row.actual) };
}
async function readTarget(client: Query, locked = false): Promise<JobRow> {
  const row = (await client.query(`SELECT document,revision,owner,expires FROM uid_brands_v2.jobs WHERE id=$1 AND owner=$2 ${locked ? 'FOR UPDATE' : ''}`, [T.jobId, T.owner])).rows[0];
  if (!row || typeof row.document !== 'string') fail('TARGET_JOB_NOT_FOUND');
  const record = JSON.parse(row.document) as StoredJob;
  if (record.jobId !== T.jobId || record.owner !== T.owner || record.storageRevision !== row.revision || Date.parse(record.expiresAt) !== integer(row.expires)
    || Date.parse(record.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(record.createdAt))) fail('TARGET_IDENTITY_OR_EXPIRY');
  if (record.snapshot?.packet?.execution?.[record.stepIndex] !== 'ACQUIRE_SOURCE'
    || !['BLOCKED', 'RUNNING', 'READY'].includes(record.state)
    || record.plan != null || Object.keys(record.assets ?? {}).length || record.render != null || record.delivery != null
    || (record.approvals?.length ?? 0) || Object.keys(record.qc ?? {}).length) fail('TARGET_NOT_UNBOUND_RESEARCH');
  if ((await client.query('SELECT 1 FROM uid_brands_v2.leases WHERE job=$1 AND expires>$2', [T.jobId, Date.now()])).rows.length) fail('TARGET_HAS_ACTIVE_LEASE');
  return { record, document: row.document, revision: integer(row.revision) };
}
/** Bound each hash query by bytes. A single large image is permitted only up to
 * the existing32MiB image limit and remains subject to the unchanged10s timeout. */
export function evidenceByteBatches<T extends { byteLength: number }>(rows: readonly T[]): T[][] {
  if (rows.length > MAINTENANCE_LIMITS.rows) fail('ARTIFACT_COUNT_BOUND');
  const batches: T[][] = []; let batch: T[] = [], size = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.byteLength) || row.byteLength < 1 || row.byteLength > MAINTENANCE_LIMITS.imageBytes) fail('ARTIFACT_IDENTITY_INVALID');
    if (batch.length && size + row.byteLength > MAINTENANCE_LIMITS.hashBatchBytes) { batches.push(batch); batch = []; size = 0; }
    batch.push(row); size += row.byteLength;
  }
  if (batch.length) batches.push(batch); return batches;
}
async function inventory(client: Query, allowEmpty = false) {
  // Reading TOAST lengths is cheap; do not hash all127MiB in one statement.
  const rows = (await client.query(`SELECT hash,mime,octet_length(bytes) size FROM uid_brands_v2.artifacts
    WHERE job=$1 ORDER BY hash LIMIT $2`, [T.jobId, MAINTENANCE_LIMITS.rows + 1])).rows;
  if ((!allowEmpty && !rows.length) || rows.length > MAINTENANCE_LIMITS.rows) fail('ARTIFACT_COUNT_BOUND');
  let total = 0;
  for (const row of rows) { const n = integer(row.size); if (!hex.test(row.hash) || !['image/png', 'image/jpeg', 'image/webp'].includes(row.mime) || !n || n > MAINTENANCE_LIMITS.imageBytes) fail('ARTIFACT_IDENTITY_INVALID'); total += n; }
  if (total > MAINTENANCE_LIMITS.totalBytes) fail('ARTIFACT_TOTAL_BOUND');
  for (const batch of evidenceByteBatches(rows.map(row => ({ hash: row.hash as string, mime: row.mime as string, byteLength: integer(row.size) })))) {
    const checked = (await client.query("SELECT hash,mime,octet_length(bytes) size,encode(sha256(bytes),'hex') actual FROM uid_brands_v2.artifacts WHERE job=$1 AND hash=ANY($2::text[]) ORDER BY hash", [T.jobId, batch.map(row => row.hash)])).rows;
    if (checked.length !== batch.length) fail('ARTIFACT_INVENTORY_CHANGED');
    for (const row of checked) { const original = batch.find(r => r.hash === row.hash); if (!original || original.mime !== row.mime || original.byteLength !== integer(row.size) || row.hash !== row.actual) fail('ARTIFACT_IDENTITY_INVALID'); }
  }
  return rows.map(row => ({ hash: row.hash as string, mime: row.mime as string, size: integer(row.size), actual: row.hash as string }));
}
function checkOriginalJob(job: JobRow, plan: EvidenceMaintenanceManifest) {
  if (job.revision !== plan.revision || sha(job.document) !== plan.jobDocumentHash || job.record.expiresAt !== plan.expiresAt || job.record.createdAt !== plan.createdAt) fail('TARGET_CHANGED_SINCE_BACKUP');
}
function manifestJob(plan: EvidenceMaintenanceManifest): StoredJob { return { jobId: T.jobId, owner: T.owner, storageRevision: plan.revision, createdAt: plan.createdAt, updatedAt: plan.createdAt, expiresAt: plan.expiresAt }; }

/** A repeatable-read snapshot; writes local backup files only, never database data. */
export async function prepareEvidenceMaintenance(client: Query, directory: string): Promise<{ manifest: EvidenceMaintenanceManifest; manifestHash: string; quota: { tracked: number; actual: number }; migrationRequired: boolean }> {
  await assertPrivateDirectory(dirname(directory)); await mkdir(directory, { mode: 0o700 }); await syncDirectory(dirname(directory)); await assertPrivateDirectory(directory);
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout='10000ms'");
    const hasProof = await assertEvidenceMaintenanceSchema(client, false), quota = await evidenceMaintenanceQuota(client, hasProof), job = await readTarget(client), rows = await inventory(client);
    const entries: Entry[] = [];
    for (const row of rows) {
      const raw = (await client.query('SELECT bytes FROM uid_brands_v2.artifacts WHERE job=$1 AND hash=$2', [T.jobId, row.hash])).rows[0];
      const bytes = Buffer.from(raw.bytes); if (bytes.length !== integer(row.size) || sha(bytes) !== row.hash) fail('SOURCE_ARTIFACT_CHANGED');
      const proof = await createEvidenceVerification(job.record, bytes, row.mime);
      const previous = hasProof ? (await client.query('SELECT document FROM uid_brands_v2.evidence_verifications WHERE job=$1 AND hash=$2', [T.jobId, row.hash])).rows[0]?.document ?? null : null;
      if (previous !== null && !sameEvidenceTechnicalFields(validateEvidenceVerification(JSON.parse(previous), job.record, row.hash), proof)) fail('EXISTING_PROOF_CONFLICT');
      await privateWrite(join(directory, row.hash + '.blob'), bytes);
      if (sha(await privateRead(join(directory, row.hash + '.blob'), MAINTENANCE_LIMITS.imageBytes)) !== row.hash) fail('BACKUP_VERIFY_FAILED');
      entries.push({ sha256: row.hash, byteLength: bytes.length, mime: row.mime, proof, priorProofDocument: previous }); bytes.fill(0);
    }
    const manifest: EvidenceMaintenanceManifest = { schemaVersion: 'uid.v2.target-evidence-backup/1', ...T, revision: job.revision, jobDocumentHash: sha(job.document), createdAt: job.record.createdAt, expiresAt: job.record.expiresAt, observedAt: new Date().toISOString(), entries, totalBytes: entries.reduce((n, e) => n + e.byteLength, 0), proofBytes: entries.reduce((n, e) => n + (e.priorProofDocument === null ? Buffer.byteLength(JSON.stringify(e.proof)) : 0), 0) };
    const text = JSON.stringify(manifest, null, 2) + '\n', manifestHash = sha(text);
    await privateWrite(join(directory, 'manifest.json'), text); await privateWrite(join(directory, 'manifest.sha256'), manifestHash + '\n');
    return { manifest, manifestHash, quota, migrationRequired: !hasProof };
  } finally { await client.query('ROLLBACK'); }
}

/** Re-decode each backup before taking the quota lock. No supplied metadata can
 * substitute for the verified local bytes. Exact prior proof strings are retained. */
export async function readVerifiedEvidenceBackup(directory: string, expectedManifestHash: string): Promise<EvidenceMaintenanceManifest> {
  await assertPrivateDirectory(directory); const raw = await privateRead(join(directory, 'manifest.json'), MAINTENANCE_LIMITS.manifestBytes);
  if (!hex.test(expectedManifestHash) || sha(raw) !== expectedManifestHash || (await privateRead(join(directory, 'manifest.sha256'), 65)).toString() !== expectedManifestHash + '\n') fail('BACKUP_MANIFEST_HASH_MISMATCH');
  const m = JSON.parse(raw.toString('utf8')) as EvidenceMaintenanceManifest;
  if (m.schemaVersion !== 'uid.v2.target-evidence-backup/1' || m.projectRef !== T.projectRef || m.owner !== T.owner || m.jobId !== T.jobId || !Number.isSafeInteger(m.revision) || m.revision < 0 || !hex.test(m.jobDocumentHash)
    || !Array.isArray(m.entries) || !m.entries.length || m.entries.length > MAINTENANCE_LIMITS.rows) fail('BACKUP_MANIFEST_INVALID');
  const job = manifestJob(m); let total = 0, proofBytes = 0; const seen = new Set<string>();
  for (const entry of m.entries) {
    if (!hex.test(entry.sha256) || seen.has(entry.sha256)) fail('BACKUP_ENTRY_INVALID'); seen.add(entry.sha256);
    const bytes = await privateRead(join(directory, entry.sha256 + '.blob'), MAINTENANCE_LIMITS.imageBytes);
    if (sha(bytes) !== entry.sha256 || bytes.length !== entry.byteLength) fail('BACKUP_BYTES_MISMATCH');
    const proof = validateEvidenceVerification(entry.proof, job, entry.sha256), actual = await createEvidenceVerification(job, bytes, entry.mime); bytes.fill(0);
    if (!sameEvidenceTechnicalFields(proof, actual)) fail('BACKUP_PROOF_MISMATCH');
    if (entry.priorProofDocument !== null && (typeof entry.priorProofDocument !== 'string' || !sameEvidenceTechnicalFields(validateEvidenceVerification(JSON.parse(entry.priorProofDocument), job, entry.sha256), actual))) fail('BACKUP_PRIOR_PROOF_INVALID');
    total += entry.byteLength; proofBytes += entry.priorProofDocument === null ? Buffer.byteLength(JSON.stringify(proof)) : 0;
  }
  if (total !== m.totalBytes || proofBytes !== m.proofBytes || total > MAINTENANCE_LIMITS.totalBytes || total <= proofBytes) fail('BACKUP_TOTAL_INVALID'); return m;
}

/** Only aggregate digests leave SQL. All current jobs/history/receipts/leases/
 * telemetry and all other jobs' artifacts/proofs must remain exactly unchanged. */
async function protectedDigest(client: Query): Promise<string> {
  const row = (await client.query(`SELECT encode(sha256(convert_to(coalesce(string_agg(kind||':'||key||':'||digest,E'\\n' ORDER BY kind,key),''),'UTF8')),'hex') digest FROM (
    SELECT 'jobs' kind,id key,encode(sha256(convert_to(row_to_json(j)::text,'UTF8')),'hex') digest FROM uid_brands_v2.jobs j
    UNION ALL SELECT 'history',job||':'||revision,encode(sha256(convert_to(document,'UTF8')),'hex') FROM uid_brands_v2.history
    UNION ALL SELECT 'receipts',job||':'||operation,encode(sha256(convert_to(row_to_json(r)::text,'UTF8')),'hex') FROM uid_brands_v2.receipts r
    UNION ALL SELECT 'leases',job,encode(sha256(convert_to(row_to_json(l)::text,'UTF8')),'hex') FROM uid_brands_v2.leases l
    UNION ALL SELECT 'telemetry',id::text,encode(sha256(convert_to(row_to_json(t)::text,'UTF8')),'hex') FROM uid_brands_v2.telemetry t
    UNION ALL SELECT 'artifacts',job||':'||hash,encode(sha256(bytes),'hex')||':'||mime FROM uid_brands_v2.artifacts WHERE job<>$1
    UNION ALL SELECT 'proofs',job||':'||hash,encode(sha256(convert_to(document,'UTF8')),'hex') FROM uid_brands_v2.evidence_verifications WHERE job<>$1
  ) protected`, [T.jobId])).rows[0]; if (!row || !hex.test(row.digest)) fail('PROTECTED_DIGEST_FAILED'); return row.digest;
}

export async function applyEvidenceMaintenance(rawClient: Query, directory: string, manifestHash: string, mode: 'convert' | 'restore' = 'convert') {
  if (!['convert', 'restore'].includes(mode)) fail('MAINTENANCE_MODE_INVALID');
  const plan = await readVerifiedEvidenceBackup(directory, manifestHash); const deadline = performance.now() + MAINTENANCE_LIMITS.transactionMs;
  const client: Query = { query: async (sql, values) => { if (performance.now() > deadline) fail('MAINTENANCE_DEADLINE'); const result = await rawClient.query(sql, values); if (performance.now() > deadline) fail('MAINTENANCE_DEADLINE'); return result; } };
  let committed = false, commitAttempted = false;
  try {
    await client.query('BEGIN'); await client.query("SET LOCAL lock_timeout='2000ms'"); await client.query("SET LOCAL statement_timeout='10000ms'");
    if ((await client.query('SELECT bytes FROM uid_brands_v2.store_usage WHERE singleton FOR UPDATE')).rows.length !== 1) fail('QUOTA_ROW_MISSING');
    await assertEvidenceMaintenanceSchema(client); const job = await readTarget(client, true); checkOriginalJob(job, plan);
    const quotaBefore = await evidenceMaintenanceQuota(client), protectedBefore = await protectedDigest(client);
    const selectedHashes = plan.entries.map(e => e.sha256);
    const raw = await inventory(client, true);
    const proofs = (await client.query('SELECT hash,document FROM uid_brands_v2.evidence_verifications WHERE job=$1 AND hash=ANY($2::text[]) ORDER BY hash', [T.jobId, selectedHashes])).rows;
    const rawMap = new Map(raw.map(r => [r.hash, r])), proofMap = new Map(proofs.map(r => [r.hash, r.document]));
    const selected = new Set(plan.entries.map(e => e.sha256));
    if (raw.some(r => !selected.has(r.hash))) fail('TARGET_ARTIFACT_INVENTORY_CHANGED');
    let delta = 0, affected = 0;
    const insertProofs: { hash: string; document: string }[] = [], deleteBlobs: { hash: string; mime: string; size: number }[] = [];
    for (const entry of plan.entries) {
      const row = rawMap.get(entry.sha256), document = proofMap.get(entry.sha256), newDocument = JSON.stringify(entry.proof);
      if (row && (row.actual !== entry.sha256 || row.mime !== entry.mime || integer(row.size) !== entry.byteLength)) fail('CURRENT_ARTIFACT_MISMATCH');
      const expectedProof = entry.priorProofDocument ?? newDocument;
      if (document !== undefined && document !== expectedProof) fail('CURRENT_PROOF_CHANGED');
      if (mode === 'convert') {
        // An already completed exact conversion is a harmless replay. Mixed rows
        // are supported only when every missing blob has its exact saved proof.
        if (!row) { if (document !== expectedProof) fail('SOURCE_ARTIFACT_MISSING'); continue; }
        if (entry.priorProofDocument !== null && document !== entry.priorProofDocument) fail('PRIOR_PROOF_CHANGED');
        if (document === undefined) { insertProofs.push({ hash: entry.sha256, document: newDocument }); delta += Buffer.byteLength(newDocument); }
        deleteBlobs.push({ hash: entry.sha256, mime: entry.mime, size: entry.byteLength }); delta -= entry.byteLength; affected++;
      } else {
        if (!row && document !== expectedProof) fail('RESTORE_PROOF_MISSING');
        if (!row) { const bytes = await privateRead(join(directory, entry.sha256 + '.blob'), MAINTENANCE_LIMITS.imageBytes); if (sha(bytes) !== entry.sha256 || bytes.length !== entry.byteLength) fail('BACKUP_BYTES_CHANGED'); const r = await client.query('INSERT INTO uid_brands_v2.artifacts(job,hash,mime,bytes) VALUES($1,$2,$3,$4) RETURNING hash', [T.jobId, entry.sha256, entry.mime, bytes]); bytes.fill(0); if (r.rows.length !== 1) fail('ARTIFACT_RESTORE_FAILED'); delta += entry.byteLength; affected++; }
        if (entry.priorProofDocument === null && document !== undefined) { const r = await client.query('DELETE FROM uid_brands_v2.evidence_verifications WHERE job=$1 AND hash=$2 AND document=$3 RETURNING hash', [T.jobId, entry.sha256, newDocument]); if (r.rows.length !== 1) fail('PROOF_RESTORE_CAS_FAILED'); delta -= Buffer.byteLength(newDocument); }
      }
    }
    if (insertProofs.length) { const inserted = await client.query(`INSERT INTO uid_brands_v2.evidence_verifications(job,hash,document)
      SELECT $1,x.hash,x.document FROM jsonb_to_recordset($2::jsonb) AS x(hash text,document text) RETURNING hash`, [T.jobId, JSON.stringify(insertProofs)]);
      if (inserted.rows.length !== insertProofs.length) fail('PROOF_INSERT_FAILED'); }
    // Direct composite-primary-key statements avoid re-hashing the whole target
    // in a bulk join. Every delete still verifies actual bytes and exact metadata.
    // All statements remain inside this single quota-locked transaction.
    for (const blob of deleteBlobs) {
      const removed = await client.query("DELETE FROM uid_brands_v2.artifacts WHERE job=$1 AND hash=$2 AND mime=$3 AND octet_length(bytes)=$4 AND encode(sha256(bytes),'hex')=$2 RETURNING hash", [T.jobId, blob.hash, blob.mime, blob.size]);
      if (removed.rows.length !== 1) fail('ARTIFACT_DELETE_CAS_FAILED');
    }
    const expectedQuota = quotaBefore.tracked + delta;
    if (expectedQuota < 0 || expectedQuota > MAINTENANCE_LIMITS.totalBytes) fail('RESTORE_CAPACITY_REQUIRED');
    if (delta) { const r = await client.query('UPDATE uid_brands_v2.store_usage SET bytes=$1 WHERE singleton AND bytes=$2 RETURNING bytes', [expectedQuota, quotaBefore.tracked]); if (r.rows.length !== 1) fail('QUOTA_CAS_FAILED'); }
    const finalRaw = await inventory(client, true);
    const finalProofs = new Map((await client.query('SELECT hash,document FROM uid_brands_v2.evidence_verifications WHERE job=$1 AND hash=ANY($2::text[])', [T.jobId, selectedHashes])).rows.map(r => [r.hash, r.document]));
    if (mode === 'convert' ? finalRaw.length !== 0 : finalRaw.length !== plan.entries.length) fail('FINAL_ARTIFACT_COUNT_MISMATCH');
    for (const e of plan.entries) {
      const doc = finalProofs.get(e.sha256); if (mode === 'convert') { if (doc !== (e.priorProofDocument ?? JSON.stringify(e.proof))) fail('FINAL_PROOF_MISMATCH'); validateEvidenceVerification(JSON.parse(doc), job.record, e.sha256); }
      else { const r = finalRaw.find(row => row.hash === e.sha256); if (!r || r.actual !== e.sha256 || r.mime !== e.mime || integer(r.size) !== e.byteLength || doc !== (e.priorProofDocument ?? undefined)) fail('FINAL_RESTORE_MISMATCH'); }
    }
    const quotaAfter = await evidenceMaintenanceQuota(client); if (quotaAfter.tracked !== expectedQuota || await protectedDigest(client) !== protectedBefore) fail('FINAL_PRESERVATION_FAILED');
    checkOriginalJob(await readTarget(client, true), plan);
    if (performance.now() > deadline) fail('MAINTENANCE_DEADLINE'); commitAttempted = true; await rawClient.query('COMMIT'); committed = true;
    return { mode, affected, quotaBefore, quotaAfter, byteDelta: delta, manifestHash, protectedDataUnchanged: true, protectedDigest: protectedBefore, targetRevisionUnchanged: true, verifiedBackup: true, mutationsPerformed: affected > 0 || delta !== 0 };
  } catch (error) { if (commitAttempted && !committed && error instanceof Error) Object.assign(error, { maintenanceCommitOutcomeUnknown: true }); throw error; }
  finally { if (!committed) { try { await rawClient.query('ROLLBACK'); } catch {} } }
}
