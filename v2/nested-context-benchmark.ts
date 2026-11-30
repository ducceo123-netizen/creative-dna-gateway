/** Offline byte benchmark: exact same-response aliases, never model tokens or EO. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { contentHash, createSnapshot, stageContext, type Packet } from './rules.ts';
import { compactStageContext, expandStageContext, COVERAGE_REF, VALUE_ALIAS_SCHEMA } from './wire-context.ts';
// Independently shipped dependency-free decoder must reconstruct identical data.
// @ts-expect-error The distributed dependency-free test kit intentionally has no TS declaration bundle.
import { expandStageContextWire } from './test-kit/common.mjs';

const stages = ['init', 'research', 'references', 'content', 'allocation', 'materials', 'qc', 'mapping', 'review', 'packaging'];
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
export function benchmarkNestedContext(packet: Packet) {
  const snapshot = createSnapshot(packet, { sourceUrl: 'https://wuonwttmkadwsmefjukv.supabase.co/functions/v1/compile-onepage-job',
    observedAt: '2026-11-28T00:00:00.000Z', baselineCommit: '87bf39d1f38eb1d0baee159b921efbd7e3aaf923', visibility: 'public' });
  const measurements = stages.map(stage => {
    const original = stageContext(snapshot, stage, { templateMode: 'gtk' }), before = structuredClone(original);
    const coverageOnly: any = structuredClone(original);
    delete coverageOnly.receipt.requiredRuleIds; delete coverageOnly.receipt.ruleHashes; coverageOnly.receipt.coverageRef = COVERAGE_REF;
    const wire = compactStageContext(original), expanded = expandStageContext(wire), kitExpanded = expandStageContextWire(wire);
    assert.deepEqual(original, before); assert.deepEqual(expanded, original); assert.deepEqual(kitExpanded, original);
    assert.deepEqual(wire.data, original.data); assert.deepEqual(wire.aliases, original.aliases); assert.deepEqual(wire.coverage, original.coverage);
    const { receipt, ...base } = expanded; assert.equal(contentHash(base), receipt.bundleHash);
    const previousBytes = bytes(coverageOnly), wireBytes = bytes(wire);
    assert.ok(wireBytes <= previousBytes);
    return { stage, fullBytes: bytes(original), coverageOnlyBytes: previousBytes, nestedWireBytes: wireBytes,
      additionalSavedBytes: previousBytes - wireBytes, additionalSavedPercent: 100 * (1 - wireBytes / previousBytes),
      aliasCount: wire.receipt.valueAliases?.entries.length || 0, requiredRuleCount: original.coverage.requiredRuleIds.length,
      exactRoundtrip: true, independentTestKitRoundtrip: true, canonicalBundleHashUnchanged: true,
      dataAndRuleTextUnchanged: true, unknownFieldsRetained: true };
  });
  return { brand: packet.resolved?.brand, packetHash: contentHash(packet), snapshotHash: snapshot.hash, measurements,
    totalAdditionalSavedBytes: measurements.reduce((sum, row) => sum + row.additionalSavedBytes, 0) };
}
async function main() {
  const directory = process.argv[2]; if (!directory) throw Error('Provide authorized captured-packet directory.');
  const results = [];
  for (const brand of ['pawfecthouse', 'giftsoul', 'soulprise']) {
    const capture = JSON.parse(await readFile(resolve(directory, 'optimization-before-' + brand + '.json'), 'utf8'));
    results.push(benchmarkNestedContext(capture.full.packet));
  }
  console.log(JSON.stringify({ schemaVersion: 'uid-v2.nested-context-byte-benchmark/1', observedAt: new Date().toISOString(),
    wireSchema: VALUE_ALIAS_SCHEMA, networkCalls: 0, modelCalls: 0, productionWrites: 0, deployments: 0, rawCanonicalTextExported: false,
    results, totalContexts: results.length * stages.length, totalAdditionalSavedBytes: results.reduce((sum, row) => sum + row.totalAdditionalSavedBytes, 0),
    actualTokenUsage: null, cost: null, creativeEO: 'NOT_RUN',
    limitations: ['Bytes are JSON UTF-8 sizes, not measured token usage, billing, or model quality.',
      'Offline captured public packets; no live compiler or GPT calls.',
      'Only reviewed portable-quality template metadata is deduplicated; all source text remains in each response.',
      'No stage hiding, canonical rule rewriting, or cross-call context cache is introduced.'] }, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
