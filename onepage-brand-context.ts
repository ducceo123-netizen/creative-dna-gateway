import { sourceHashes } from './supabase/functions/_shared/creative-quality.ts';

type Brand = 'pawfecthouse' | 'giftsoul' | 'soulprise';
type AdaptedBrand = Exclude<Brand, 'pawfecthouse'>;
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type DnaNode = { [key: string]: Json } & { slug: string; content_md: string };
export type OnepageBrandDnaLoader = (brand: AdaptedBrand, branch: 'onepage-system') => Promise<unknown>;
export type OnepageBrandContextErrorCode =
  | 'ONEPAGE_BRAND_CONTEXT_INVALID_BRAND'
  | 'ONEPAGE_BRAND_CONTEXT_PACKET_MISMATCH'
  | 'ONEPAGE_BRAND_CONTEXT_SOURCE_HASH_MISSING'
  | 'ONEPAGE_BRAND_CONTEXT_RESOLVER_MISMATCH'
  | 'ONEPAGE_BRAND_CONTEXT_DNA_MISSING'
  | 'ONEPAGE_BRAND_CONTEXT_DNA_INVALID'
  | 'ONEPAGE_BRAND_CONTEXT_SOURCE_HASH_MISMATCH'
  | 'ONEPAGE_BRAND_CONTEXT_LOAD_FAILED';

/** Safe to expose: neither upstream response bodies nor loader errors are retained. */
export class OnepageBrandContextError extends Error {
  readonly status = 502;
  readonly retryable: boolean;
  constructor(readonly code: OnepageBrandContextErrorCode) {
    super(code);
    this.name = 'OnepageBrandContextError';
    this.retryable = code === 'ONEPAGE_BRAND_CONTEXT_LOAD_FAILED';
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const normalize = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const fail = (code: OnepageBrandContextErrorCode): never => { throw new OnepageBrandContextError(code); };
const MAX_DNA_BYTES = 1024 * 1024;

function verifiedNode(value: unknown): DnaNode {
  if (!object(value) || typeof value.slug !== 'string' || !value.slug.trim()
    || typeof value.content_md !== 'string' || !value.content_md.trim()) {
    return fail('ONEPAGE_BRAND_CONTEXT_DNA_MISSING');
  }
  // A resolver supplies JSON. Validate before hashing/recursion so cyclic objects,
  // non-JSON extensions and unbounded input cannot enter the shared pending read.
  let visited = 0;
  const validate = (item: unknown, depth: number): void => {
    if (++visited > 100_000 || depth > 40) fail('ONEPAGE_BRAND_CONTEXT_DNA_INVALID');
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) { for (const child of item) validate(child, depth + 1); return; }
    if (!object(item) || ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
      return fail('ONEPAGE_BRAND_CONTEXT_DNA_INVALID');
    }
    for (const child of Object.values(item)) validate(child, depth + 1);
  };
  validate(value, 0);
  if (value.metadata !== undefined && !object(value.metadata)) fail('ONEPAGE_BRAND_CONTEXT_DNA_INVALID');
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_DNA_BYTES) fail('ONEPAGE_BRAND_CONTEXT_DNA_INVALID');
  return JSON.parse(serialized) as DnaNode;
}

function freeze(value: Json): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
}

function guidance(brand: AdaptedBrand, sourceHash: string) {
  return {
    schema_version: 'uid-onepage-brand-context/1' as const,
    brand,
    source_hash: sourceHash,
    canonical_dna_path: '/onepage_brand_dna',
    authority: 'CANONICAL_DNA_WITH_SERVER_EXECUTION_GUIDANCE' as const,
    instructions: [
      'Read the full active-brand DNA at canonical_dna_path before planning or generating materials. Apply its own visual direction to generated images, banners, icons, scenes, light, casting, props and typography printed within an image. Preserve canonical copy and exact user content locks.',
      'Keep the fixed shared Onepage UI and layout unchanged: do not recolor, retype or reflow interface text, components or sections. Shared structure and mechanics do not transfer another brand’s generated-material appearance. Do not inherit another brand’s palette, fonts, grading, casting or decorative style in materials. Use exact tokens only where supported by active-brand evidence; do not invent missing values.',
      'Preserve canonical rules, product truth, user-locked copy, all workflow steps and quality gates. Use same-brand references when available. If optional same-brand references are unavailable, keep the authorized flow moving and mark visual parity UNVERIFIED; required-reference and final-review gates still apply. A metadata match is not visual inspection or EO approval.',
    ],
  };
}

/** Coalesce only pending exact reads. The canonical source hash does not bind all
 * full-node extensions (e.g. input_schema), so completed nodes must not be cached.
 * No account/job evidence or reference pixels enter the bounded pending map. */
export function createOnepageBrandContextEnricher(options: { maxEntries?: number } = {}) {
  const maxEntries = options.maxEntries ?? 12;
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 12) throw new Error('INVALID_BRAND_CONTEXT_CACHE_LIMIT');
  const cache = new Map<string, Promise<DnaNode>>();

  return async function enrich<P extends Record<string, any>>(packet: P, brand: string, loader: OnepageBrandDnaLoader): Promise<P & {
    onepage_brand_dna?: DnaNode; onepage_brand_context?: ReturnType<typeof guidance>;
  }> {
    const expected = normalize(brand);
    if (expected === 'pawfecthouse') return packet;
    if (expected !== 'giftsoul' && expected !== 'soulprise') return fail('ONEPAGE_BRAND_CONTEXT_INVALID_BRAND');
    if (!object(packet) || !object(packet.resolved) || normalize(packet.resolved.brand) !== expected
      || normalize(packet.resolved.branch) !== 'onepage-system') return fail('ONEPAGE_BRAND_CONTEXT_PACKET_MISMATCH');
    const quality = packet.creative_quality_contract;
    if (object(quality) && object(quality.route)
      && (normalize(quality.route.brand) !== expected || normalize(quality.route.branch) !== 'onepage-system')) {
      return fail('ONEPAGE_BRAND_CONTEXT_PACKET_MISMATCH');
    }
    const sourceHash = object(quality) && object(quality.source_hashes) ? quality.source_hashes.brand_dna : undefined;
    if (typeof sourceHash !== 'string' || !/^[0-9a-f]{64}$/.test(sourceHash)) return fail('ONEPAGE_BRAND_CONTEXT_SOURCE_HASH_MISSING');
    const key = expected + ':' + sourceHash;
    let pending = cache.get(key);
    if (pending) { cache.delete(key); cache.set(key, pending); }
    else {
      pending = (async () => {
        let raw: unknown;
        try { raw = await loader(expected, 'onepage-system'); }
        catch { return fail('ONEPAGE_BRAND_CONTEXT_LOAD_FAILED'); }
        if (!object(raw) || !object(raw.brand) || normalize(raw.brand.slug) !== expected
          || !object(raw.branch) || normalize(raw.branch.slug) !== 'onepage-system'
          || (raw.resolved !== undefined && (!object(raw.resolved)
            || normalize(raw.resolved.brand) !== expected || normalize(raw.resolved.branch) !== 'onepage-system'))) {
          return fail('ONEPAGE_BRAND_CONTEXT_RESOLVER_MISMATCH');
        }
        const node = verifiedNode(raw.brand_dna);
        // This is exactly sourceHashes(raw).brand_dna; hashing the unrelated,
        // much larger branch is unnecessary and cannot change this node's hash.
        const actual = (await sourceHashes({ brand_dna: node })).brand_dna;
        if (actual !== sourceHash) return fail('ONEPAGE_BRAND_CONTEXT_SOURCE_HASH_MISMATCH');
        freeze(node);
        return node;
      })();
      cache.set(key, pending);
      while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
    }
    let node: DnaNode;
    try { node = await pending; }
    catch (error) {
      if (cache.get(key) === pending) cache.delete(key);
      if (error instanceof OnepageBrandContextError) throw error;
      return fail('ONEPAGE_BRAND_CONTEXT_DNA_INVALID');
    }
    finally { if (cache.get(key) === pending) cache.delete(key); }
    return { ...packet, onepage_brand_dna: structuredClone(node), onepage_brand_context: guidance(expected, sourceHash) };
  };
}

export const enrichOnepageBrandContext = createOnepageBrandContextEnricher();
