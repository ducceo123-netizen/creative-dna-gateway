import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright';
import sharp from '../tools/creative-quality/sharp.ts';
import { buildOnepagePacket } from '../supabase/functions/_shared/onepage-packet.ts';
import { QUALITY_SCHEMA, sourceHashes, type QualityRule } from '../supabase/functions/_shared/creative-quality.ts';
import { attachOnepageUiTemplate, getOnepageUiTemplate } from '../onepage-ui-template.ts';
import { createPreviewBundle, deliveryHash, deliverySlots, packageOnepage, renderOnepage, type DeliveryInput, type RenderedOnepage } from './delivery.ts';
import { readStoredZip } from './delivery-zip.ts';

const brands = ['pawfecthouse', 'giftsoul', 'soulprise'] as const;
type Brand = typeof brands[number];
type Mode = 'gtk' | 'faq';
const legacy = {
  gtk: { version: '2026-10-11.v3', html: 'fdab769e0b48f1b49abf1b558b4230eb36cc12b0e2b2e4264bf5a03478bbb4ad', css: '4671a41229fe5b3704d2825661f5ef1f7087500e513ddd2eb21eea3877291154' },
  faq: { version: '2026-11-11.faq.v2', html: '0fb614f28ea8fe5ecb0f9e03a23f4a100d73777b4c10dcb46954cfba7898b17e', css: 'b8ae1c670fdb11521394967eec678aa02b15922f5392726d929502661b7644d1' },
} as const;
const categories: QualityRule['category'][] = ['content', 'typography', 'banner', 'proof', 'brand_style', 'delivery', 'workflow'];

/** Approved-shape synthetic catalog, never actual product evidence or creative approval. */
async function packet(brand: Brand) {
  const dna = {
    brand: { slug: brand },
    branch: { slug: 'onepage-system', version: 'synthetic-brand-render-1', content_md: 'Synthetic rendering fixture only. Shared layout and exact image slots remain unchanged.', metadata: {} as Record<string, unknown> },
    brand_dna: { slug: 'brand-dna', version: 'synthetic-brand-render-1', content_md: `${brand}: synthetic local brand expression for mechanical regression tests.`, metadata: {} },
    visual_references: [] as unknown[],
  };
  const scope = { brands: [brand], branches: ['onepage-system'] };
  const rules: QualityRule[] = categories.map(category => ({
    id: `synthetic.${brand}.${category}`, category, scope,
    key: category === 'brand_style' ? 'brand.active_expression' : category === 'delivery' ? 'delivery.mapping_format' : category,
    value: category === 'delivery' ? 'PNG' : category,
    instruction: `Synthetic ${brand} ${category} instruction; no product truth or artistic approval is asserted.`,
    sources: [{ node: category === 'brand_style' ? 'brand_dna' : 'branch', locator: 'Synthetic local test source' }],
  }));
  rules.push({ id: `synthetic.${brand}.final-package`, key: 'delivery.final_package', value: 'WEBP_ASSETS_PLUS_ONE_PNG_MAPPING', instruction: 'Use canonical WebP assets and one full-page PNG mapping.', category: 'delivery', scope, sources: [{ node: 'branch', locator: 'Synthetic local test source' }] });
  dna.branch.metadata.creative_quality_contract = { schema_version: QUALITY_SCHEMA, revision: 'synthetic-approved-shape-1', source_hashes: await sourceHashes(dna), rules, references: [] };
  const compiled = await buildOnepagePacket(dna);
  const attached = attachOnepageUiTemplate(compiled, brand, 'onepage-system');
  assert.equal(attached.creative_quality_contract.status, 'COMPILED');
  assert.equal(attached.quality_execution_guard.status, 'COMPILED');
  assert.equal(attached.template_policy_compatibility.status, 'COMPATIBLE');
  assert.equal(attached.packaging_contract.status, 'READY_AFTER_QA_AND_FINAL_OUTCOME_REVIEW');
  return attached;
}

let assetsPromise: Promise<DeliveryInput['assets']> | undefined;
async function allAssets(p: Record<string, any>) {
  assetsPromise ??= (async () => {
    const result: DeliveryInput['assets'] = Object.create(null);
    for (const [i, spec] of deliverySlots(p, 'gtk').entries()) {
      const size = /^(\d+)x(\d+)$/.exec(spec.size), width = size ? Number(size[1]) : 600, height = size ? Number(size[2]) : 600;
      const background = { r: 45 + i * 7, g: 107, b: 150, alpha: 1 };
      const bytes = await sharp({ create: { width, height, channels: 4, background } }).webp({ lossless: true }).toBuffer();
      result[spec.slot] = { bytes, sha256: deliveryHash(bytes), revision: 1 };
    }
    return result;
  })();
  return assetsPromise;
}
async function fixture(brand: Brand, mode: Mode): Promise<DeliveryInput> {
  const p = await packet(brand), template = p.ui_mapping_templates[mode], all = await allAssets(p);
  const slots: string[] = mode === 'faq'
    ? [...template.text_slots.filter((s: string) => !/^faq_(question|answer)_/.test(s)), ...['01', '02', '03'].flatMap(n => [`faq_question_${n}`, `faq_answer_${n}`])]
    : template.text_slots;
  const text = Object.fromEntries(slots.map(slot => [slot, slot.startsWith('title_') ? 'Synthetic layout test' : slot.startsWith('faq_question_') ? 'Does this preview verify actual product evidence?' : 'Synthetic visual fixture only. It checks layout and typography, without product evidence or creative approval.']));
  const assets = Object.fromEntries(deliverySlots(p, mode).map(({ slot }) => [slot, { ...all[slot], bytes: Buffer.from(all[slot].bytes) }]));
  return { packet: p, mode, text, assets, contentRevision: 1, ...(mode === 'faq' ? { faqCount: 3 } : {}) };
}
function review(render: RenderedOnepage) {
  const now = new Date().toISOString();
  return {
    approval: { inputHash: render.inputHash, contentRevision: render.contentRevision, reviewer: 'synthetic-brand-fixture', approvedAt: now },
    visualReview: { inputHash: render.inputHash, desktopHash: render.desktop.sha256, mobileHash: render.mobile.sha256, reviewer: 'synthetic-brand-fixture', method: 'human_visual' as const, observations: 'Synthetic test attestation exercises package mechanics only; no real artistic or product review.', reviewedAt: now },
  };
}

async function inspectOffline(browser: Browser, entries: ReturnType<typeof readStoredZip>, brand: Brand, mode: Mode) {
  const dir = await mkdtemp(join(tmpdir(), 'uid-brand-materials-'));
  const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', deviceScaleFactor: 1 });
  const requests: string[] = [], results: Record<string, any>[] = [], shots = new Map<number, Buffer>();
  try {
    for (const entry of entries) { if (entry.name.startsWith('assets/')) await mkdir(join(dir, 'assets'), { recursive: true }); await writeFile(join(dir, entry.name), entry.bytes); }
    await context.route('**/*', route => {
      if (route.request().url().startsWith('file:') || route.request().url().startsWith('data:')) return route.continue();
      requests.push(new URL(route.request().url()).origin); return route.abort();
    });
    const page = await context.newPage();
    for (const width of [1280, 390, 798, 799]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(pathToFileURL(join(dir, 'index.html')).href, { waitUntil: 'load' });
      await page.evaluate(async () => {
        await document.fonts.ready; await Promise.all([...document.images].map(image => image.decode()));
      });
      const metrics = await page.evaluate(() => ({
        width: innerWidth, scrollWidth: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
        text: ['[data-text-slot="title_01"]', '[data-text-slot="description_01"]', '.uid-product-content-heading'].map(selector => {
          const element = document.querySelector(selector)!;
          const css = getComputedStyle(element), rect = element.getBoundingClientRect();
          return { family: css.fontFamily, color: css.color, weight: css.fontWeight, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }),
        cards: [...document.querySelectorAll('.uid-product-occasions .uid-occasions__content')].map(element => {
          const css = getComputedStyle(element); return { background: css.backgroundColor, border: css.borderTopColor, borderWidth: css.borderTopWidth, borderStyle: css.borderTopStyle, radius: css.borderTopLeftRadius };
        }),
        faqRows: document.querySelectorAll('[data-faq-item]').length,
        missing: [...document.images].filter(image => !image.complete || !image.naturalWidth).length,
      }));
      assert.ok(metrics.scrollWidth <= width + 1, `${brand}/${mode}/${width}: horizontal overflow`);
      assert.equal(metrics.missing, 0); assert.ok(metrics.height > 900);
      assert.equal(metrics.faqRows, mode === 'faq' ? 3 : 0); assert.equal(metrics.cards.length, 4);
      results.push(metrics);
      if (width === 1280 || width === 390) shots.set(width, await page.screenshot({ fullPage: true, type: 'png' }));
    }
    assert.deepEqual(requests, [], 'Offline preview must not fetch external resources');
    return { results, shots };
  } finally { await context.close(); await rm(dir, { recursive: true, force: true }); }
}

function rasterDifference(a: Buffer, b: Buffer, width: number, height: number, channels: number) {
  assert.equal(a.length, b.length);
  let pixels = 0, maxChannelDelta = 0, minX = width, minY = height, maxX = 0, maxY = 0;
  for (let i = 0; i < a.length; i += channels) {
    let changed = false;
    for (let channel = 0; channel < channels; channel++) {
      const delta = Math.abs(a[i + channel] - b[i + channel]);
      if (delta) { changed = true; maxChannelDelta = Math.max(maxChannelDelta, delta); }
    }
    if (!changed) continue;
    const pixel = i / channels, x = pixel % width, y = Math.floor(pixel / width);
    pixels++; minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  // Concurrent Chromium runs produced six edge pixels of one glyph, each off
  // by one 8-bit channel level. Permit only that bounded anti-alias class, never
  // changed layout, missing image pixels, or a perceptible color/font change.
  const accepted = pixels <= 20 && maxChannelDelta <= 1 && pixels / (width * height) <= 0.00002;
  return { accepted, pixels, maxChannelDelta, fraction: pixels / (width * height), bounds: { minX, minY, maxX, maxY } };
}

async function assertSamePixels(current: Buffer, baseline: Buffer, label: string) {
  const [a, b] = await Promise.all([sharp(current).raw().toBuffer({ resolveWithObject: true }), sharp(baseline).raw().toBuffer({ resolveWithObject: true })]);
  assert.deepEqual(a.info, b.info, label + ': dimensions');
  const difference = rasterDifference(a.data, b.data, a.info.width, a.info.height, a.info.channels);
  if (!difference.accepted) {
    const dir = await mkdtemp(join(tmpdir(), 'uid-brand-pixel-diff-'));
    await Promise.all([writeFile(join(dir, 'current.png'), current), writeFile(join(dir, 'baseline.png'), baseline),
      writeFile(join(dir, 'diff.json'), JSON.stringify({ synthetic: true, label, ...difference, dimensions: a.info, currentHash: deliveryHash(current), baselineHash: deliveryHash(baseline) }, null, 2))]);
    assert.fail(`${label}: decoded pixels changed; synthetic diagnostics: ${dir}`);
  }
  return { label, pixels: difference.pixels, maxChannelDelta: difference.maxChannelDelta, fraction: difference.fraction };
}

test('screenshot comparison permits only measured single-level glyph variance and rejects missing icons or color changes', () => {
  const width = 390, height = 2888, baseline = Buffer.alloc(width * height * 3, 255);
  const tinyGlyphVariance = Buffer.from(baseline); tinyGlyphVariance.fill(254, 0, 6 * 3);
  assert.deepEqual(rasterDifference(tinyGlyphVariance, baseline, width, height, 3).accepted, true);
  const missingIcon = Buffer.from(baseline); missingIcon.fill(107, 0, 18_768 * 3);
  assert.equal(rasterDifference(missingIcon, baseline, width, height, 3).accepted, false);
  const changedColor = Buffer.from(baseline); changedColor[0] = 253;
  assert.equal(rasterDifference(changedColor, baseline, width, height, 3).accepted, false);
  const excessiveNoise = Buffer.from(baseline); excessiveNoise.fill(254, 0, 21 * 3);
  assert.equal(rasterDifference(excessiveNoise, baseline, width, height, 3).accepted, false);
});

test('all three brands retain immutable shared template pins and receive their own material-generation guidance', async () => {
  for (const brand of brands) {
    const p = await packet(brand);
    assert.equal(p.portable_quality_playbook.brand, brand);
    assert.ok(p.creative_quality_contract.rules.some((rule: QualityRule) => rule.key === 'brand.active_expression' && rule.scope.brands.includes(brand)));
    for (const mode of ['gtk', 'faq'] as const) {
      const pinned = p.ui_mapping_templates[mode], original = getOnepageUiTemplate(legacy[mode].version, 'source') as any;
      assert.equal(pinned.version, legacy[mode].version);
      assert.equal(pinned.sha256.html, legacy[mode].html); assert.equal(pinned.sha256.css, legacy[mode].css);
      assert.equal(deliveryHash(original.html), legacy[mode].html); assert.equal(deliveryHash(original.css), legacy[mode].css);
      assert.equal(pinned.brand_style, undefined); assert.deepEqual(pinned.asset_slots, original.asset_slots); assert.deepEqual(pinned.text_slots, original.text_slots);
      assert.equal(pinned.portable_quality_playbook.brand, brand);
      if (brand !== 'pawfecthouse') {
        const guidance = pinned.portable_quality_playbook;
        assert.equal(guidance.active_pawfecthouse_brand_style, false); assert.equal(guidance.rules.icons.style, undefined);
        assert.equal(guidance.rules.brand_expression.brand, brand);
        assert.match(guidance.rules.brand_expression.instruction, /material|asset|generated/i);
        assert.doesNotMatch(guidance.rules.brand_expression.instruction, /Use brand_style.*UI tokens/);
        assert.ok(!guidance.rules.banner.preferred_workflow.includes('inspect_true_pfh_reference_if_approved_and_available'));
      }
    }
  }
  const input = await fixture('soulprise', 'gtk'), changed = structuredClone(input.packet);
  changed.ui_mapping_templates.gtk.sha256.css = '0'.repeat(64);
  await assert.rejects(renderOnepage({ ...input, packet: changed }), /PINNED_TEMPLATE_MISMATCH/);
});

test('identical synthetic materials render identical shared UI for every brand in GTK/FAQ with unchanged delivery gates', { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  const baseline = new Map<Mode, { render: RenderedOnepage; offline: Awaited<ReturnType<typeof inspectOffline>> }>();
  try {
    for (const brand of brands) for (const mode of ['gtk', 'faq'] as const) {
      const input = await fixture(brand, mode), before = structuredClone(input.packet);
      const render = await renderOnepage(input);
      assert.deepEqual(input.packet, before, 'Rendering must never rewrite a pinned packet');
      assert.equal(render.templateVersion, legacy[mode].version);
      assert.equal(render.templateHashes.html, legacy[mode].html); assert.equal(render.templateHashes.css, legacy[mode].css);
      assert.deepEqual(render.checks.map(check => check.width), [1440, 390, 798, 799]);
      const preview = await createPreviewBundle(input, render, { jobId: `synthetic-materials-${brand}-${mode}`, contentRevision: 1 });
      const entries = readStoredZip(preview.zip), offline = await inspectOffline(browser, entries, brand, mode);
      const prior = baseline.get(mode);
      const rasterComparisons: Awaited<ReturnType<typeof assertSamePixels>>[] = [];
      if (prior) {
        assert.equal(render.html, prior.render.html); assert.equal(render.css, prior.render.css);
        assert.equal(render.inputHash, prior.render.inputHash, 'Brand guidance must not silently restyle identical bound materials');
        assert.deepEqual(render.checks, prior.render.checks); assert.deepEqual(offline.results, prior.offline.results);
        for (const viewport of ['desktop', 'mobile'] as const) rasterComparisons.push(await assertSamePixels(render[viewport].bytes, prior.render[viewport].bytes, `${brand}/${mode}/${viewport}`));
        for (const width of [1280, 390]) rasterComparisons.push(await assertSamePixels(offline.shots.get(width)!, prior.offline.shots.get(width)!, `${brand}/${mode}/offline-${width}`));
      } else baseline.set(mode, { render, offline });
      const production = await packageOnepage({ input, render, productLineName: 'Synthetic Materials Layout', productSlug: 'synthetic_materials_layout', ...review(render) });
      assert.equal(production.manifest.files.length, mode === 'gtk' ? 19 : 16); assert.equal(production.manifest.visualQcPerformedByServer, false);
      assert.deepEqual(preview.manifest.templateHashes, render.templateHashes);
      const changedCopy = { ...input, text: { ...input.text, title_01: 'Changed synthetic copy' } };
      await assert.rejects(createPreviewBundle(changedCopy, render, { jobId: 'changed-materials', contentRevision: 1 }), /STALE_OR_CHANGED_RENDER/);
      await assert.rejects(packageOnepage({ input: changedCopy, render, productLineName: 'Synthetic Materials Layout', productSlug: 'synthetic_materials_layout', ...review(render) }), /STALE_OR_CHANGED_RENDER/);
      if (process.env.V2_BRAND_MATERIALS_ARTIFACT_DIR) {
        const dir = join(process.env.V2_BRAND_MATERIALS_ARTIFACT_DIR, brand, mode); await mkdir(dir, { recursive: true });
        await Promise.all([
          writeFile(join(dir, 'desktop.png'), render.desktop.bytes), writeFile(join(dir, 'mobile.png'), render.mobile.bytes),
          writeFile(join(dir, 'desktop-1280.png'), offline.shots.get(1280)!), writeFile(join(dir, 'synthetic-preview.zip'), preview.zip),
          writeFile(join(dir, 'render-checks.json'), JSON.stringify({ synthetic: true, visualApproval: false, materialGenerationPerformed: false, sharedUiUnchanged: true, brand, mode, inputHash: render.inputHash, templateVersion: render.templateVersion, templateHashes: render.templateHashes, checks: render.checks, offline: offline.results,
            rasterComparison: { policy: { maxDifferingPixels: 20, maxChannelDelta: 1, maxImageFraction: 0.00002, scope: 'Screenshot glyph anti-alias variance only; template bytes, fonts, colors and geometry remain exact.' }, baseline: 'pawfecthouse', results: rasterComparisons } }, null, 2)),
        ]);
      }
    }
  } finally { await browser.close(); }
});
