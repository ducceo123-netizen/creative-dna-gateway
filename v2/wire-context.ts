/** Same-response metadata deduplication only. Never use the wire receipt as stored gate evidence. */
import { isDeepStrictEqual } from 'node:util';
import { assertSafeJson, contentHash, contextStage, type CoverageReceipt, type TemplateMode } from './rules.ts';

export const COVERAGE_REF = '#/coverage' as const;
export const VALUE_ALIAS_SCHEMA = 'uid-brands-v2.value-aliases/1' as const;
export const VALUE_ALIAS_LIMITS = Object.freeze({ entries: 64, minimumBytes: 256, valueBytes: 128 * 1024,
  contextBytes: 8 * 1024 * 1024, depth: 24, visited: 8192 });
export interface ValueAlias { path: string; source: string; sha256: string }
export interface ValueAliases { schemaVersion: typeof VALUE_ALIAS_SCHEMA; entries: ValueAlias[] }
type CoverageFields = Pick<CoverageReceipt, 'requiredRuleIds' | 'ruleHashes'>;
interface ContextFields {
  schemaVersion: string;
  snapshotHash: string;
  stage: string;
  templateMode: TemplateMode | null;
  data: unknown;
  coverage: CoverageFields;
}
interface FullContext extends ContextFields { receipt: CoverageReceipt }
interface CompactContext extends ContextFields {
  receipt: Omit<CoverageReceipt, keyof CoverageFields> & { coverageRef: typeof COVERAGE_REF; valueAliases?: ValueAliases };
}
export type CompactStageContext<T extends FullContext> = Omit<T, 'receipt'> & {
  receipt: Omit<T['receipt'], keyof CoverageFields> & { coverageRef: typeof COVERAGE_REF; valueAliases?: ValueAliases };
};
export type ExpandedStageContext<T extends CompactContext> = Omit<T, 'receipt'> & {
  receipt: Omit<T['receipt'], 'coverageRef' | 'valueAliases'> & CoverageFields;
};

function invalid(reason: string): never { throw new Error('INVALID_WIRE_CONTEXT:' + reason); }
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
// JSON has no object identity: break shared in-memory references before replacing
// a destination so neither retained data nor another record can be mutated.
function cloneTree<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneTree) as T;
  if (record(value)) {
    const copy = Object.create(Object.getPrototypeOf(value));
    for (const [key, item] of Object.entries(value)) copy[key] = cloneTree(item);
    return copy;
  }
  return value;
}
const reviewedFields = new Set(['rules', 'execution', 'confirmed_references', 'source_rule_ids']);
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const pointerPart = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
const pointer = (keys: string[]) => '#/' + keys.map(pointerPart).join('/');
function pointerParts(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('#/') || /~(?![01])/u.test(value)) invalid('VALUE_ALIAS_POINTER');
  const keys = value.slice(2).split('/').map(k => k.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (keys.length > VALUE_ALIAS_LIMITS.depth || keys.some(k => !k || forbiddenKeys.has(k)) || pointer(keys) !== value) invalid('VALUE_ALIAS_POINTER');
  return keys;
}
function at(root: unknown, keys: string[]): unknown {
  let value: any = root;
  for (const key of keys) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)
      || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) invalid('VALUE_ALIAS_PATH');
    value = value[key];
  }
  return value;
}
function replace(root: unknown, keys: string[], value: unknown) {
  const parent = at(root, keys.slice(0, -1)) as Record<string, unknown>, key = keys.at(-1)!;
  at(parent, [key]); // Existing own properties only; array length/order never change.
  parent[key] = value;
}
function reviewedRecord(value: unknown): value is { paths: string[]; value: Record<string, unknown> } {
  return record(value) && Array.isArray(value.paths) && value.paths.length > 0
    && value.paths.every(path => typeof path === 'string' && /^\/ui_mapping_templates\/(gtk|faq)\/portable_quality_playbook$/.test(path))
    && record(value.value);
}
function allowedAlias(bundle: unknown, entry: ValueAlias) {
  const destination = pointerParts(entry.path), source = pointerParts(entry.source);
  if (!Array.isArray((bundle as any).templateContextRecords)
    || destination[0] !== 'templateContextRecords' || !/^(0|[1-9]\d*)$/.test(destination[1] || '')
    || destination[2] !== 'value' || !reviewedFields.has(destination[3])
    || source[0] !== 'data' || source[1] !== 'portable_quality_playbook'
    || !isDeepStrictEqual(source.slice(2), destination.slice(3))
    || !reviewedRecord(at(bundle, destination.slice(0, 2)))) invalid('VALUE_ALIAS_SCOPE');
  return { destination, source };
}

/** Maximal exact duplicates in four reviewed playbook fields only. Sources are
 * never changed, so references cannot chain, cycle, fetch, or depend on a cache. */
function compactValues(result: any) {
  if (!record(result.data?.portable_quality_playbook) || !Array.isArray(result.templateContextRecords)) return;
  const beforeBytes = jsonBytes(result);
  const entries: ValueAlias[] = []; let visited = 0;
  const visit = (destination: string[], source: string[]) => {
    if (++visited > VALUE_ALIAS_LIMITS.visited || entries.length >= VALUE_ALIAS_LIMITS.entries || destination.length > VALUE_ALIAS_LIMITS.depth) return;
    let left: unknown, right: unknown;
    try { left = at(result, destination); right = at(result, source); } catch { return; }
    const serialized = JSON.stringify(left), size = Buffer.byteLength(serialized);
    if (size >= VALUE_ALIAS_LIMITS.minimumBytes && size <= VALUE_ALIAS_LIMITS.valueBytes
      && isDeepStrictEqual(left, right) && serialized === JSON.stringify(right)) {
      const entry = { path: pointer(destination), source: pointer(source), sha256: contentHash(right) };
      if (entry.path.length <= 2048 && entry.source.length <= 2048 && size - jsonBytes(entry) - 4 > 64) {
        entries.push(entry); replace(result, destination, null); return;
      }
    }
    if (left !== null && typeof left === 'object') for (const key of Object.keys(left)) {
      if (key && !forbiddenKeys.has(key)) visit([...destination, key], [...source, key]);
    }
  };
  result.templateContextRecords.forEach((entry: unknown, index: number) => {
    if (!reviewedRecord(entry)) return;
    for (const field of reviewedFields) if (Object.hasOwn(entry.value, field)) {
      visit(['templateContextRecords', String(index), 'value', field], ['data', 'portable_quality_playbook', field]);
    }
  });
  if (entries.length) {
    result.receipt.valueAliases = { schemaVersion: VALUE_ALIAS_SCHEMA, entries };
    const compactBytes = jsonBytes(result), expandedEstimate = compactBytes + entries.reduce((sum, entry) => sum + jsonBytes(at(result, pointerParts(entry.source))) - 4, 0);
    if (compactBytes >= beforeBytes || expandedEstimate > VALUE_ALIAS_LIMITS.contextBytes) {
      for (const entry of entries) replace(result, pointerParts(entry.path), cloneTree(at(result, pointerParts(entry.source))));
      delete result.receipt.valueAliases;
    }
  }
}

function expandValues(result: any) {
  if (!Object.hasOwn(result.receipt, 'valueAliases')) return;
  const aliases = result.receipt.valueAliases;
  if (!record(aliases) || Object.keys(aliases).sort().join(',') !== 'entries,schemaVersion'
    || aliases.schemaVersion !== VALUE_ALIAS_SCHEMA || !Array.isArray(aliases.entries)
    || !aliases.entries.length || aliases.entries.length > VALUE_ALIAS_LIMITS.entries) invalid('VALUE_ALIAS_MANIFEST');
  let expandedBytes = jsonBytes(result);
  const destinations: string[][] = [], operations: Array<{ keys: string[]; value: unknown }> = [];
  for (const entry of aliases.entries) {
    if (!record(entry) || Object.keys(entry).sort().join(',') !== 'path,sha256,source'
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) invalid('VALUE_ALIAS_ENTRY');
    const { destination, source } = allowedAlias(result, entry as unknown as ValueAlias);
    if (destinations.some(keys => (keys.length <= destination.length && keys.every((key, index) => destination[index] === key))
      || (destination.length <= keys.length && destination.every((key, index) => keys[index] === key)))) invalid('VALUE_ALIAS_OVERLAP');
    destinations.push(destination);
    if (at(result, destination) !== null) invalid('VALUE_ALIAS_PLACEHOLDER');
    const value = at(result, source), size = jsonBytes(value);
    if (size < VALUE_ALIAS_LIMITS.minimumBytes || size > VALUE_ALIAS_LIMITS.valueBytes || contentHash(value) !== entry.sha256) invalid('VALUE_ALIAS_SOURCE');
    expandedBytes += size - 4;
    if (expandedBytes > VALUE_ALIAS_LIMITS.contextBytes) invalid('VALUE_ALIAS_EXPANSION_LIMIT');
    operations.push({ keys: destination, value });
  }
  for (const operation of operations) replace(result, operation.keys, cloneTree(operation.value));
  delete result.receipt.valueAliases;
}
function validateContext(value: unknown): asserts value is ContextFields & { receipt: Record<string, unknown> } {
  assertSafeJson(value);
  if (jsonBytes(value) > VALUE_ALIAS_LIMITS.contextBytes) invalid('CONTEXT_SIZE_LIMIT');
  if (!record(value) || value.schemaVersion !== 'uid-brands-v2.stage-context/1' || !record(value.data)
    || !record(value.coverage) || !record(value.receipt)) invalid('CONTEXT_SHAPE');
  const { receipt, coverage } = value;
  if (typeof value.snapshotHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.snapshotHash)
    || typeof receipt.bundleHash !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.bundleHash)
    || typeof value.stage !== 'string' || contextStage(value.stage) !== value.stage
    || ![null, 'gtk', 'faq'].includes(value.templateMode as TemplateMode | null)
    || receipt.snapshotHash !== value.snapshotHash || receipt.stage !== value.stage
    || receipt.templateMode !== value.templateMode) invalid('RECEIPT_IDENTITY');
  const ids = coverage.requiredRuleIds, hashes = coverage.ruleHashes;
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.length)
    || new Set(ids).size !== ids.length || !record(hashes)
    || Object.keys(hashes).length !== ids.length
    || ids.some(id => !Object.hasOwn(hashes, id) || typeof hashes[id] !== 'string'
      || !/^[a-f0-9]{64}$/.test(hashes[id]))) invalid('COVERAGE_SHAPE');
}

/**
 * The original bundle and persisted full receipt are untouched. All rule text, aliases,
 * unknown fields and wrapper metadata remain in this response. The hash still identifies
 * the original canonical bundle; no replacement hash or cross-call cache is introduced.
 */
export function compactStageContext<T extends FullContext>(bundle: T): CompactStageContext<T> {
  validateContext(bundle);
  if (Object.hasOwn(bundle.receipt, 'coverageRef') || Object.hasOwn(bundle.receipt, 'valueAliases')) invalid('RESERVED_RECEIPT_FIELD');
  if (!isDeepStrictEqual(bundle.receipt.requiredRuleIds, bundle.coverage.requiredRuleIds)
    || !isDeepStrictEqual(bundle.receipt.ruleHashes, bundle.coverage.ruleHashes)) invalid('COVERAGE_MISMATCH');
  const result = cloneTree(bundle) as unknown as CompactStageContext<T>;
  const receipt = result.receipt as Record<string, unknown>;
  delete receipt.requiredRuleIds;
  delete receipt.ruleHashes;
  receipt.coverageRef = COVERAGE_REF;
  compactValues(result);
  return result;
}

/** Restore fixed coverage and optional reviewed one-hop value references. Old
 * coverage-only wire responses remain valid. No outside values are ever read. */
export function expandStageContext<T extends CompactContext>(bundle: T): ExpandedStageContext<T> {
  validateContext(bundle);
  if (bundle.receipt.coverageRef !== COVERAGE_REF
    || Object.hasOwn(bundle.receipt, 'requiredRuleIds') || Object.hasOwn(bundle.receipt, 'ruleHashes')) invalid('COVERAGE_REFERENCE');
  const result = cloneTree(bundle) as unknown as ExpandedStageContext<T>;
  expandValues(result);
  const receipt = result.receipt as Record<string, unknown>;
  delete receipt.coverageRef;
  receipt.requiredRuleIds = structuredClone(bundle.coverage.requiredRuleIds);
  receipt.ruleHashes = structuredClone(bundle.coverage.ruleHashes);
  if (jsonBytes(result) > VALUE_ALIAS_LIMITS.contextBytes) invalid('EXPANDED_CONTEXT_SIZE_LIMIT');
  return result;
}
