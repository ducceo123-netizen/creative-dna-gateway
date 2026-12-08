import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHashes } from '../supabase/functions/_shared/creative-quality.ts';
import { createOnepageBrandContextEnricher, OnepageBrandContextError } from '../onepage-brand-context.ts';

async function fixture(brand = 'soulprise', version = '1') {
  const resolver = {
    brand: { slug: brand }, branch: { slug: 'onepage-system' },
    resolved: { brand, branch: 'onepage-system' },
    brand_dna: { slug: 'brand-dna', version, content_md: `${brand} ${version}: own brand expression, never a shared brand default.`, metadata: { approved: true }, input_schema: { unknown_extension: ['preserved', { all: true }] }, title: 'Full canonical node', confidence: 'core' },
  };
  const packet = {
    resolved: { brand, branch: 'onepage-system' },
    creative_quality_contract: { status: 'COMPILED', route: { brand, branch: 'onepage-system' }, source_hashes: await sourceHashes(resolver), rules: [{ id: 'shared.structure', instruction: 'Keep every shared rule intact.' }, { id: `brand.${brand}`, instruction: 'Keep exact active-brand rule.' }] },
    execution: Array.from({ length: 23 }, (_, i) => ({ step: i + 1 })), unknown_field: { retain: ['exact', 'shape'] },
  };
  return { resolver, packet };
}

const errorCode = (code: string) => (error: unknown) => {
  assert.ok(error instanceof OnepageBrandContextError); assert.equal(error.code, code); assert.equal(error.message, code); return true;
};

test('non-PFH enrichment preserves full DNA, all canonical rules and packet extensions without mutation', async () => {
  for (const brand of ['soulprise', 'giftsoul']) {
    const { packet, resolver } = await fixture(brand), before = structuredClone(packet);
    const enrich = createOnepageBrandContextEnricher();
    const result = await enrich(packet, brand, async (requested, branch) => {
      assert.equal(requested, brand); assert.equal(branch, 'onepage-system'); return resolver;
    });
    assert.deepEqual(packet, before);
    const { onepage_brand_dna, onepage_brand_context, ...rest } = result;
    assert.deepEqual(rest, packet); assert.deepEqual(onepage_brand_dna, resolver.brand_dna);
    assert.equal(onepage_brand_context?.source_hash, packet.creative_quality_contract.source_hashes.brand_dna);
    assert.equal(onepage_brand_context?.canonical_dna_path, '/onepage_brand_dna');
    assert.equal(onepage_brand_context?.authority, 'CANONICAL_DNA_WITH_SERVER_EXECUTION_GUIDANCE');
    assert.match(onepage_brand_context!.instructions.join(' '), /UNVERIFIED/);
    assert.match(onepage_brand_context!.instructions.join(' '), /typography printed within an image/);
    assert.match(onepage_brand_context!.instructions.join(' '), /do not recolor, retype or reflow interface/);
    assert.match(onepage_brand_context!.instructions.join(' '), /required-reference and final-review gates still apply/);
    assert.equal(result.execution.length, 23);
  }
});

test('PawfectHouse returns the exact original object and never invokes the loader', async () => {
  const packet = Object.freeze({ untouched: true });
  const result = await createOnepageBrandContextEnricher()(packet, ' PawfectHouse ', async () => { throw Error('must not call'); });
  assert.equal(result, packet);
});

test('expected, packet and resolver brand/branch mismatches fail closed', async () => {
  const { packet, resolver } = await fixture(); const enrich = createOnepageBrandContextEnricher(); let calls = 0;
  const loader = async () => { calls++; return resolver; };
  await enrich(packet, ' SoulPrise ', loader);
  await assert.rejects(enrich(packet, 'giftsoul', loader), errorCode('ONEPAGE_BRAND_CONTEXT_PACKET_MISMATCH'));
  await assert.rejects(enrich({ ...packet, resolved: { brand: 'soulprise', branch: 'ldp' } }, 'soulprise', loader), errorCode('ONEPAGE_BRAND_CONTEXT_PACKET_MISMATCH'));
  await assert.rejects(enrich(packet, 'unknown', loader), errorCode('ONEPAGE_BRAND_CONTEXT_INVALID_BRAND'));
  assert.equal(calls, 1);
  for (const alter of [
    (r: typeof resolver) => { r.brand.slug = 'pawfecthouse'; },
    (r: typeof resolver) => { r.branch.slug = 'ldp'; },
    (r: typeof resolver) => { r.resolved.brand = 'giftsoul'; },
    (r: typeof resolver) => { r.resolved.branch = 'ldp'; },
  ]) {
    const wrong = structuredClone(resolver); alter(wrong);
    await assert.rejects(createOnepageBrandContextEnricher()(packet, 'soulprise', async () => wrong), errorCode('ONEPAGE_BRAND_CONTEXT_RESOLVER_MISMATCH'));
  }
});

test('hash drift fetches the new exact node; stale or cross-brand nodes never pass verification', async () => {
  const a = await fixture(), b = await fixture('soulprise', '2'), foreign = await fixture('giftsoul');
  const enrich = createOnepageBrandContextEnricher(); let calls = 0;
  await enrich(a.packet, 'soulprise', async () => { calls++; return a.resolver; });
  await assert.rejects(enrich(b.packet, 'soulprise', async () => { calls++; return a.resolver; }), errorCode('ONEPAGE_BRAND_CONTEXT_SOURCE_HASH_MISMATCH'));
  const fresh = await enrich(b.packet, 'soulprise', async () => { calls++; return b.resolver; });
  assert.equal(fresh.onepage_brand_dna!.version, '2'); assert.equal(calls, 3);
  const forged = { ...foreign.packet, creative_quality_contract: { ...foreign.packet.creative_quality_contract, source_hashes: a.packet.creative_quality_contract.source_hashes } };
  await assert.rejects(enrich(forged, 'giftsoul', async () => foreign.resolver), errorCode('ONEPAGE_BRAND_CONTEXT_SOURCE_HASH_MISMATCH'));
});

test('missing DNA/hash and malformed oversized/non-JSON nodes fail closed without fallback', async () => {
  const { packet, resolver } = await fixture();
  await assert.rejects(createOnepageBrandContextEnricher()({ ...packet, creative_quality_contract: {} }, 'soulprise', async () => resolver), errorCode('ONEPAGE_BRAND_CONTEXT_SOURCE_HASH_MISSING'));
  for (const brand_dna of [undefined, null, {}, { ...resolver.brand_dna, content_md: ' ' }]) {
    await assert.rejects(createOnepageBrandContextEnricher()(packet, 'soulprise', async () => ({ ...resolver, brand_dna })), errorCode('ONEPAGE_BRAND_CONTEXT_DNA_MISSING'));
  }
  for (const brand_dna of [{ ...resolver.brand_dna, content_md: 'x'.repeat(1024 * 1024 + 1) }, { ...resolver.brand_dna, invalid: undefined }, { ...resolver.brand_dna, invalid: new Date() }]) {
    await assert.rejects(createOnepageBrandContextEnricher()(packet, 'soulprise', async () => ({ ...resolver, brand_dna })), errorCode('ONEPAGE_BRAND_CONTEXT_DNA_INVALID'));
  }
});

test('concurrent exact reads coalesce and every caller receives an independent node and metadata', async () => {
  const { packet, resolver } = await fixture(); const enrich = createOnepageBrandContextEnricher(); let calls = 0;
  let release!: (value: unknown) => void;
  const wait = new Promise(resolve => { release = resolve; });
  const loader = async () => { calls++; return wait; };
  const one = enrich(packet, 'soulprise', loader), two = enrich(packet, 'SoulPrise', loader);
  assert.equal(calls, 1); release(resolver);
  const [a, b] = await Promise.all([one, two]); assert.deepEqual(a, b);
  a.onepage_brand_dna!.content_md = 'caller mutation'; a.onepage_brand_context!.instructions[0] = 'caller mutation';
  resolver.brand_dna.content_md = 'loader mutation after read';
  const fresh = await fixture();
  const c = await enrich(packet, 'soulprise', async () => { calls++; return fresh.resolver; });
  assert.deepEqual(c, b); assert.equal(calls, 2); assert.notEqual(c.onepage_brand_dna, b.onepage_brand_dna);
});

test('loader failures expose only a typed sanitized error and are evicted for retry', async () => {
  const { packet, resolver } = await fixture(); const enrich = createOnepageBrandContextEnricher(); let calls = 0;
  await assert.rejects(enrich(packet, 'soulprise', async () => { calls++; throw Error('secret upstream URL, raw response and token'); }), error => {
    assert.ok(error instanceof OnepageBrandContextError); assert.equal(error.retryable, true);
    assert.equal(error.code, 'ONEPAGE_BRAND_CONTEXT_LOAD_FAILED'); assert.doesNotMatch(JSON.stringify(error), /secret|token|URL/); return true;
  });
  const result = await enrich(packet, 'soulprise', async () => { calls++; return resolver; });
  assert.equal(calls, 2); assert.deepEqual(result.onepage_brand_dna, resolver.brand_dna);
});

test('unhashed full-node fields are freshly loaded on the next compile with the same canonical hash', async () => {
  const { packet, resolver } = await fixture(), enrich = createOnepageBrandContextEnricher(); let calls = 0;
  const load = async () => { calls++; return resolver; };
  const before = await enrich(packet, 'soulprise', load);
  resolver.brand_dna.input_schema.unknown_extension = ['new exact guidance']; resolver.brand_dna.title = 'New title';
  assert.equal((await sourceHashes(resolver)).brand_dna, packet.creative_quality_contract.source_hashes.brand_dna);
  const after = await enrich(packet, 'soulprise', load);
  assert.equal(calls, 2); assert.deepEqual(after.onepage_brand_dna, resolver.brand_dna);
  assert.notDeepEqual(before.onepage_brand_dna, after.onepage_brand_dna);
});

test('pending-map bounds evict old requests without losing results; factory instances do not share state', async () => {
  const enrich = createOnepageBrandContextEnricher({ maxEntries: 1 }), a = await fixture(), b = await fixture('soulprise', '2'); let calls = 0;
  const releases: (() => void)[] = [];
  const load = (resolver: typeof a.resolver) => async () => {
    calls++; return new Promise(resolve => { releases.push(() => resolve(resolver)); });
  };
  const pending = [enrich(a.packet, 'soulprise', load(a.resolver)), enrich(b.packet, 'soulprise', load(b.resolver)),
    enrich(a.packet, 'soulprise', load(a.resolver)), createOnepageBrandContextEnricher()(a.packet, 'soulprise', load(a.resolver))];
  assert.equal(calls, 4);
  releases.forEach(release => release());
  const results = await Promise.all(pending);
  assert.deepEqual(results[0], results[2]); assert.deepEqual(results[0], results[3]);
  assert.equal(results[1].onepage_brand_dna!.version, '2');
  assert.throws(() => createOnepageBrandContextEnricher({ maxEntries: 13 }), /INVALID_BRAND_CONTEXT_CACHE_LIMIT/);
});
