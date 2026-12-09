import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, chmod, readFile, rm, writeFile, lstat, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import sharp from 'sharp';
import { migratePgStore, type PgClientLike, type PgPoolLike } from './postgres-store.ts';
import { EVIDENCE_MAINTENANCE_TARGET as T, MAINTENANCE_LIMITS, evidenceByteBatches, prepareEvidenceMaintenance, applyEvidenceMaintenance, readVerifiedEvidenceBackup, evidenceMaintenanceQuota, assertEvidenceMaintenanceSchema } from './maintenance-evidence.ts';
import { createEvidenceVerification } from './evidence-verification.ts';
import type { StoredJob } from './store.ts';

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
class LocalPool {
  private tail = Promise.resolve();
  constructor(readonly db: PGlite) {}
  pool(): PgPoolLike { return { connect: () => this.connect(), end: async () => {} }; }
  async connect(): Promise<PgClientLike> {
    const previous = this.tail; let unlock!: () => void; this.tail = new Promise<void>(r => { unlock = r; }); await previous;
    return { query: async (sql, args) => { const r = args ? await this.db.query(sql, args) : (await this.db.exec(sql)).at(-1)!; return { rows: r.rows as Record<string, any>[], rowCount: r.affectedRows }; }, release: unlock };
  }
}
async function fixture(width = 32, height = 32) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'uid-evidence-maint-'))); await chmod(directory, 0o700);
  const db = new PGlite(), pool = new LocalPool(db); await migratePgStore(pool.pool()); const client = await pool.connect();
  await client.query('ALTER ROLE postgres BYPASSRLS');
  await client.query(await readFile(new URL('./migrations/003_evidence_verifications.sql', import.meta.url), 'utf8'));
  const now = Date.now(), job: StoredJob = { jobId: T.jobId, owner: T.owner, storageRevision: 11, createdAt: new Date(now - 10000).toISOString(), updatedAt: new Date(now - 5000).toISOString(), expiresAt: new Date(now + 3600000).toISOString(),
    state: 'BLOCKED', stepIndex: 0, snapshot: { packet: { execution: ['ACQUIRE_SOURCE'] } }, assets: {}, qc: {}, approvals: [], inspections: [{ artifactHash: 'unaltered inspection fixture', observations: 'must be byte-identical' }], references: [], research: { preserved: 'Unicode 你好' } };
  const original = JSON.stringify(job), other = JSON.stringify({ jobId: 'private-fixture', owner: 'tenant:private', keep: 'private content is never exported' });
  for (const [id, owner, doc] of [[T.jobId, T.owner, original], ['private-fixture', 'tenant:private', other]]) {
    await client.query('INSERT INTO uid_brands_v2.jobs VALUES($1,$2,$3,$4,11,$5,$6)', [id, owner, 'fixture', 'hash', now + 3600000, doc]);
    await client.query('INSERT INTO uid_brands_v2.history VALUES($1,11,$2)', [id, doc]);
  }
  const images: Buffer[] = [];
  for (let n = 1; n <= 3; n++) {
    const pixels = Buffer.alloc(width * height * 3); for (let i = 0; i < pixels.length; i++) pixels[i] = (i * (n * 3 + 11) + Math.floor(i / 41)) % 256;
    const bytes = await sharp(pixels, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer(); images.push(bytes);
    await client.query('INSERT INTO uid_brands_v2.artifacts VALUES($1,$2,$3,$4)', [T.jobId, hash(bytes), 'image/png', bytes]);
  }
  await client.query('INSERT INTO uid_brands_v2.artifacts VALUES($1,$2,$3,$4)', ['private-fixture', hash(images[0]), 'image/png', images[0]]);
  // A pre-existing proof must be preserved byte-for-byte across conversion/restoration.
  const prior = JSON.stringify(await createEvidenceVerification(job, images[0], 'image/png'));
  await client.query('INSERT INTO uid_brands_v2.evidence_verifications VALUES($1,$2,$3)', [T.jobId, hash(images[0]), prior]);
  const recalc = async () => client.query(`UPDATE uid_brands_v2.store_usage SET bytes=
    (SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.jobs)+(SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.history)
    +(SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.receipts)+(SELECT coalesce(sum(octet_length(bytes)),0) FROM uid_brands_v2.artifacts)
    +(SELECT coalesce(sum(octet_length(document)),0) FROM uid_brands_v2.evidence_verifications)+(SELECT coalesce(sum(octet_length(event)),0) FROM uid_brands_v2.telemetry)`);
  await recalc();
  const snapshot = async () => {
    const tables = ['jobs', 'history', 'receipts', 'artifacts', 'evidence_verifications', 'leases', 'telemetry', 'store_usage']; const result: any = {};
    for (const table of tables) result[table] = (await client.query(`SELECT row_to_json(t) r FROM uid_brands_v2.${table} t ORDER BY row_to_json(t)::text`)).rows;
    return result;
  };
  return { directory, db, client, pool, job, original, images, prior, recalc, snapshot,
    close: async () => { client.release(); await db.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('target conversion preserves exact job/history/private rows, quota, replay and reversible raw bytes', async () => {
  const f = await fixture(); try {
    const before = await f.snapshot(), backup = join(f.directory, 'backup');
    const prepared = await prepareEvidenceMaintenance(f.client, backup); assert.equal(prepared.migrationRequired, false);
    assert.deepEqual(await f.snapshot(), before); assert.equal(prepared.manifest.entries.length, 3);
    assert.equal((await lstat(backup)).mode & 0o777, 0o700);
    for (const e of prepared.manifest.entries) assert.equal((await lstat(join(backup, e.sha256 + '.blob'))).mode & 0o777, 0o600);
    const converted = await applyEvidenceMaintenance(f.client, backup, prepared.manifestHash);
    assert.equal(converted.affected, 3); assert.equal(converted.protectedDataUnchanged, true);
    assert.equal(converted.byteDelta, prepared.manifest.proofBytes - prepared.manifest.totalBytes);
    assert.equal(converted.quotaAfter.tracked, converted.quotaBefore.tracked + converted.byteDelta);
    assert.equal((await f.client.query('SELECT document FROM uid_brands_v2.jobs WHERE id=$1', [T.jobId])).rows[0].document, f.original);
    assert.equal((await f.client.query('SELECT document FROM uid_brands_v2.evidence_verifications WHERE job=$1 AND hash=$2', [T.jobId, hash(f.images[0])])).rows[0].document, f.prior);
    assert.equal((await f.client.query('SELECT count(*) n FROM uid_brands_v2.artifacts WHERE job=$1', [T.jobId])).rows[0].n, 0);
    const replay = await applyEvidenceMaintenance(f.client, backup, prepared.manifestHash); assert.equal(replay.affected, 0); assert.equal(replay.byteDelta, 0); assert.equal(replay.mutationsPerformed, false);
    await applyEvidenceMaintenance(f.client, backup, prepared.manifestHash, 'restore'); assert.deepEqual(await f.snapshot(), before);
    const again = await applyEvidenceMaintenance(f.client, backup, prepared.manifestHash, 'restore'); assert.equal(again.affected, 0); assert.deepEqual(await f.snapshot(), before);
  } finally { await f.close(); }
});

test('an injected failure after blob deletion rolls back proofs, bytes and precise quota atomically', async () => {
  const f = await fixture(); try {
    const backup = join(f.directory, 'backup'), prepared = await prepareEvidenceMaintenance(f.client, backup), before = await f.snapshot();
    const broken = { query: async (sql: string, args?: any[]) => { const r = await f.client.query(sql, args); if (sql.startsWith('DELETE FROM uid_brands_v2.artifacts')) throw Error('injected after delete'); return r; } };
    await assert.rejects(applyEvidenceMaintenance(broken, backup, prepared.manifestHash), /injected after delete/);
    assert.deepEqual(await f.snapshot(), before); await evidenceMaintenanceQuota(f.client);
  } finally { await f.close(); }
});

test('changed revision, generated output, expiry, active lease, cross-owner and quota drift fail before deletion', async t => {
  for (const variant of ['revision', 'generated', 'expired', 'lease', 'owner', 'quota']) await t.test(variant, async () => {
    const f = await fixture(); try {
      const backup = join(f.directory, 'backup'), prepared = await prepareEvidenceMaintenance(f.client, backup);
      if (variant === 'revision') { const job = { ...f.job, storageRevision: 12 }; await f.client.query('UPDATE uid_brands_v2.jobs SET revision=12,document=$1 WHERE id=$2', [JSON.stringify(job), T.jobId]); }
      if (variant === 'generated') await f.client.query('UPDATE uid_brands_v2.jobs SET document=$1 WHERE id=$2', [JSON.stringify({ ...f.job, assets: { hero: { sha256: hash(f.images[0]) } } }), T.jobId]);
      if (variant === 'expired') await f.client.query('UPDATE uid_brands_v2.jobs SET expires=0 WHERE id=$1', [T.jobId]);
      if (variant === 'lease') await f.client.query('INSERT INTO uid_brands_v2.leases VALUES($1,$2,$3,1)', [T.jobId, 'worker', Date.now() + 100000]);
      if (variant === 'owner') await f.client.query('UPDATE uid_brands_v2.jobs SET owner=$1 WHERE id=$2', ['tenant:different', T.jobId]);
      await f.recalc(); if (variant === 'quota') await f.client.query('UPDATE uid_brands_v2.store_usage SET bytes=bytes+1');
      const before = await f.snapshot(); await assert.rejects(applyEvidenceMaintenance(f.client, backup, prepared.manifestHash)); assert.deepEqual(await f.snapshot(), before);
    } finally { await f.close(); }
  });
});

test('backup corruption, symlinks, missing files, manifest mismatch and changed inventory cannot authorize removal', async () => {
  const f = await fixture(); try {
    const backup = join(f.directory, 'backup'), prepared = await prepareEvidenceMaintenance(f.client, backup), before = await f.snapshot();
    await assert.rejects(readVerifiedEvidenceBackup(backup, '0'.repeat(64)), /BACKUP_MANIFEST_HASH_MISMATCH/);
    const entry = prepared.manifest.entries[0], path = join(backup, entry.sha256 + '.blob'), original = await readFile(path);
    await writeFile(path, Buffer.from('corrupt')); await assert.rejects(applyEvidenceMaintenance(f.client, backup, prepared.manifestHash), /BACKUP_BYTES_MISMATCH/);
    await rm(path); await symlink(join(backup, prepared.manifest.entries[1].sha256 + '.blob'), path); await assert.rejects(applyEvidenceMaintenance(f.client, backup, prepared.manifestHash));
    await rm(path); await assert.rejects(applyEvidenceMaintenance(f.client, backup, prepared.manifestHash));
    await writeFile(path, original, { mode: 0o600 }); assert.deepEqual(await f.snapshot(), before);
    await f.client.query('INSERT INTO uid_brands_v2.artifacts VALUES($1,$2,$3,$4)', [T.jobId, hash('new raw'), 'image/png', Buffer.from('new raw')]); await f.recalc();
    const changed = await f.snapshot(); await assert.rejects(applyEvidenceMaintenance(f.client, backup, prepared.manifestHash), /TARGET_ARTIFACT_INVENTORY_CHANGED/); assert.deepEqual(await f.snapshot(), changed);
  } finally { await f.close(); }
});

test('runtime retains no update/delete privilege; preparation is read-only and schema guards fail closed', async () => {
  const f = await fixture(); try {
    const before = await f.snapshot(); await f.client.query('SET ROLE uid_brands_v2_app');
    await assert.rejects(assertEvidenceMaintenanceSchema(f.client), /WRONG_MAINTENANCE_ROLE/);
    await assert.rejects(f.client.query('DELETE FROM uid_brands_v2.artifacts')); await assert.rejects(f.client.query('UPDATE uid_brands_v2.evidence_verifications SET document=document'));
    await f.client.query('RESET ROLE'); assert.deepEqual(await f.snapshot(), before);
    await f.client.query('CREATE TABLE public.legacy_app(id text)'); await assert.rejects(assertEvidenceMaintenanceSchema(f.client), /MAINTENANCE_ISOLATION_GUARD/);
  } finally { await f.close(); }
});

test('restoration refuses occupied capacity and rolls back staged bytes without removing proofs', async () => {
  const f = await fixture(); try {
    const backup = join(f.directory, 'backup'), prepared = await prepareEvidenceMaintenance(f.client, backup);
    await applyEvidenceMaintenance(f.client, backup, prepared.manifestHash); const before = await f.snapshot();
    // Model the quota boundary without allocating 128MiB in every parallel test.
    // All subsequent inserts/deletes/ROLLBACK still execute on real PostgreSQL.
    const atCapacity = { query: async (sql: string, args?: any[]) => {
      if (sql.startsWith('SELECT bytes tracked,')) return { rows: [{ tracked: 128 * 1024 * 1024, actual: 128 * 1024 * 1024 }] };
      return f.client.query(sql, args);
    } };
    await assert.rejects(applyEvidenceMaintenance(atCapacity, backup, prepared.manifestHash, 'restore'), /RESTORE_CAPACITY_REQUIRED/);
    assert.deepEqual(await f.snapshot(), before); await evidenceMaintenanceQuota(f.client);
  } finally { await f.close(); }
});

test('queued concurrent conversions preserve exactly one conversion and a no-op replay', async () => {
  const f = await fixture(); try {
    const backup = join(f.directory, 'backup'), prepared = await prepareEvidenceMaintenance(f.client, backup); f.client.release();
    // PGlite has one backend; this verifies serialized transaction/replay behavior,
    // not network multi-backend lock contention.
    const results = await Promise.all([0, 1].map(async () => { const c = await f.pool.connect(); try { return await applyEvidenceMaintenance(c, backup, prepared.manifestHash); } finally { c.release(); } }));
    assert.deepEqual(results.map(r => r.affected).sort(), [0, 3]); assert.equal(results[0].quotaAfter.tracked, results[1].quotaAfter.tracked);
    await evidenceMaintenanceQuota(f.client);
  } finally { await f.close(); }
});

test('byte groups preserve every item exactly once and bound oversize singletons', () => {
  const mib = 1024 * 1024, rows = [3, 5, 1, 9, 7, 1, 32].map((n, id) => ({ byteLength: n * mib, id }));
  const batches = evidenceByteBatches(rows); assert.deepEqual(batches.flat(), rows);
  assert.deepEqual(batches.map(b => b.map(r => r.id)), [[0, 1], [2], [3], [4, 5], [6]]);
  assert.ok(batches.every(b => b.length === 1 || b.reduce((n, r) => n + r.byteLength, 0) <= MAINTENANCE_LIMITS.hashBatchBytes));
  assert.throws(() => evidenceByteBatches([{ byteLength: 32 * mib + 1 }]), /ARTIFACT_IDENTITY_INVALID/);
  assert.throws(() => evidenceByteBatches(Array.from({ length: 151 }, () => ({ byteLength: 1 }))), /ARTIFACT_COUNT_BOUND/);
});

test('large image hashes use bounded selected lists; deletion uses exact PKs in one atomic transaction', async () => {
  const f = await fixture(1500, 1000); try {
    const backup = join(f.directory, 'backup'), prepared = await prepareEvidenceMaintenance(f.client, backup);
    assert.ok(prepared.manifest.totalBytes > MAINTENANCE_LIMITS.hashBatchBytes);
    const statements: { sql: string; args?: any[] }[] = [];
    const recording = { query: async (sql: string, args?: any[]) => { statements.push({ sql, args }); return f.client.query(sql, args); } };
    await applyEvidenceMaintenance(recording, backup, prepared.manifestHash);
    const hashes = statements.filter(s => s.sql.startsWith('SELECT hash,mime,octet_length(bytes)') && s.sql.includes('sha256(bytes)'));
    assert.equal(hashes.length, 3);
    for (const s of hashes) { assert.match(s.sql, /hash=ANY\(\$2::text\[\]\)/); assert.equal(s.args?.[1].length, 1); }
    const deletes = statements.filter(s => s.sql.startsWith('DELETE FROM uid_brands_v2.artifacts'));
    assert.equal(deletes.length, 3); assert.ok(deletes.every(s => s.sql.includes('job=$1 AND hash=$2 AND mime=$3') && s.sql.includes("encode(sha256(bytes),'hex')=$2") && !s.sql.includes('USING')));
    assert.equal(statements.filter(s => s.sql === 'BEGIN').length, 1); assert.equal(statements.filter(s => s.sql === 'COMMIT').length, 1);
    assert.ok(statements.some(s => s.sql === "SET LOCAL statement_timeout='10000ms'"));
    await evidenceMaintenanceQuota(f.client);
    // Restoration final verification uses the same bounded hash lists.
    statements.length = 0; await applyEvidenceMaintenance(recording, backup, prepared.manifestHash, 'restore');
    assert.equal(statements.filter(s => s.sql.startsWith('SELECT hash,mime,octet_length(bytes)') && s.sql.includes('sha256(bytes)')).length, 3);
  } finally { await f.close(); }
});
