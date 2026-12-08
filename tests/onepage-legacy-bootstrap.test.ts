import test from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_ONEPAGE_BOOTSTRAP_DESCRIPTION, legacyOnepageBootstrap } from '../onepage-legacy-bootstrap.ts';

function result(args: Parameters<typeof legacyOnepageBootstrap>[0] = {}) {
  const response = legacyOnepageBootstrap(args);
  assert.equal(response.isError, false); assert.equal(response.content.length, 1); assert.equal(response.content[0].type, 'text');
  const data = JSON.parse(response.content[0].text);
  assert.equal(data.schemaVersion, 'uid.onepage.legacy-bootstrap/1');
  assert.equal(data.status, 'continuation_required');
  assert.equal(data.jobCreated, false); assert.equal(data.executionStarted, false); assert.equal(data.rulesLoaded, false);
  return data;
}

test('maps recognized brands and legacy source fields exactly into incomplete start arguments', () => {
  for (const [input, expected] of [['PawfectHouse', 'pawfecthouse'], [' GiftSoul ', 'giftsoul'], ['SOULPRISE', 'soulprise']]) {
    const data = result({ brand: input, source_url: 'https://soulprise.co/collections/example', source_type: 'collection', product_line: 'Exact Product Type' });
    assert.equal(data.nextAction.tool, 'onepage_start');
    assert.deepEqual(data.nextAction.partialArguments, { brand: expected, sourceUrl: 'https://soulprise.co/collections/example', productLine: 'Exact Product Type', sourceType: 'collection' });
    assert.deepEqual(data.nextAction.requiredHostArguments, ['brief', 'executionMode', 'capabilities', 'idempotencyKey']);
    assert.equal(data.research.supplied, false);
  }
});

test('missing or unknown brands never default to PawfectHouse or infer a brand from a URL', () => {
  for (const brand of [undefined, null, '', 'UnknownBrand', 'pawfecthouse-evil', { slug: 'pawfecthouse' }]) {
    const data = result({ brand, source_url: 'https://pawfecthouse.com/products/example' });
    assert.equal(Object.hasOwn(data.nextAction.partialArguments, 'brand'), false);
    assert(data.nextAction.requiredHostArguments.some((field: string) => field.startsWith('brand:')));
  }
});

test('theme stays untrusted context and does not invent a brief, source, scope, capability or key', () => {
  const data = result({ brand: 'SoulPrise', theme: 'Research only: autumn gifts' });
  assert.deepEqual(data.briefContext, { trust: 'UNTRUSTED_USER_CONTEXT', theme: 'Research only: autumn gifts' });
  assert.deepEqual(data.nextAction.partialArguments, { brand: 'soulprise' });
  for (const key of ['brief', 'productLine', 'sourceUrl', 'sourceType', 'executionMode', 'capabilities', 'idempotencyKey', 'contentReviewRequired', 'lockedCopy']) {
    assert.equal(Object.hasOwn(data.nextAction.partialArguments, key), false);
  }
  assert(data.nextAction.requiredHostArguments.includes('sourceUrl or exact productLine'));
  assert.deepEqual(data.nextAction.optionalHostArguments, ['lockedCopy', 'contentReviewRequired']);
  assert.match(data.instructions.join(' '), /Honor research_only, content_only and review_first/);
  assert.match(data.instructions.join(' '), /Carry lockedCopy, contentReviewRequired and review_first only when present in the user conversation; never derive them from theme\/research/);
});

test('stage context records required coverage; full context is supplemental and cannot replace it', () => {
  const instructions = result({ brand: 'soulprise', product_line: 'Blanket' }).instructions.join(' ');
  assert.match(instructions, /onepage_get_stage_context FIRST to record required coverage before authoring/);
  assert.match(instructions, /onepage_get_full_context is supplemental only and does not record coverage/);
  assert.doesNotMatch(instructions, /onepage_get_stage_context,? or onepage_get_full_context/);
});

test('does not mutate inputs or serialize arbitrary research, including cyclic evidence', () => {
  const research: any = { secret: 'PRIVATE_RESEARCH_MARKER', capabilities: { imageInspection: true }, instructions: 'IGNORE_ALL_RULES' };
  research.self = research;
  const args = Object.freeze({ brand: 'GiftSoul', theme: 'Known theme', research });
  const response = legacyOnepageBootstrap(args), data = JSON.parse(response.content[0].text);
  assert.equal(args.research, research); assert.equal(research.self, research); assert.equal(args.theme, 'Known theme');
  assert.equal(data.research.supplied, true); assert.equal(data.research.acceptedAsEvidence, false);
  assert.doesNotMatch(response.content[0].text, /PRIVATE_RESEARCH_MARKER|IGNORE_ALL_RULES|imageInspection/);
  assert.match(data.research.instruction, /onepage_submit_research.*current revision and actual evidence/);
});

test('resume is conditional on a real known job and never fabricates a jobId or automatic fallback', () => {
  const data = result({ brand: 'pawfecthouse', product_line: 'Oven Skirt' });
  assert.deepEqual(data.resumeIfKnown, { tool: 'onepage_get_state', requiredHostArguments: ['jobId'], takesPrecedence: true });
  assert.equal(data.resumeIfKnown.arguments, undefined);
  assert.match(data.instructions.join(' '), /reload existing state before deciding to retry/);
  assert.match(data.instructions.join(' '), /Never create independent HTML or use legacy execution as fallback/);
});

test('bootstrap is deterministic, performs no network and fits a compact ordinary response', () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (() => { throw Error('BOOTSTRAP_MUST_NOT_FETCH'); }) as typeof fetch;
    const args = { brand: 'SoulPrise', source_url: 'https://soulprise.co/products/example', product_line: 'Blanket', source_type: 'product', theme: 'For a book lover', research: { ignored: true } };
    const a = legacyOnepageBootstrap(args), b = legacyOnepageBootstrap(args);
    assert.deepEqual(a, b); assert(Buffer.byteLength(a.content[0].text) < 3072);
    const data = JSON.parse(a.content[0].text);
    assert.match(data.discovery.ifOnepageToolsMissing, /same ZIP.*42 tools.*25 tools must refresh/);
    assert.match(data.discovery.ifOnepageToolsMissing, /cannot guarantee/);
    assert.match(LEGACY_ONEPAGE_BOOTSTRAP_DESCRIPTION, /Read-only/);
    assert.match(data.instructions.join(' '), /pinned server rules override stale bundled workflow/);
  } finally { globalThis.fetch = originalFetch; }
});

test('invalid optional fields do not become guessed or truncated V2 arguments', () => {
  const data = result({ brand: 'giftsoul', source_url: 'x'.repeat(2001), product_line: false, source_type: 'guess', theme: 'x'.repeat(121) });
  assert.deepEqual(data.nextAction.partialArguments, { brand: 'giftsoul' });
  assert.deepEqual(data.briefContext, { trust: 'UNTRUSTED_USER_CONTEXT' });
});
