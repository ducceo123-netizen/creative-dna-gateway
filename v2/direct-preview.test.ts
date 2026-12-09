import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import sharp from '../tools/creative-quality/sharp.ts';
import { bindOnepageUiTemplate, getOnepageUiTemplate } from '../onepage-ui-template.ts';
import { createDirectPreview, type DirectPreviewInput } from './direct-preview.ts';

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const aliases = { occasion_story_01: 'occasion_01', occasion_story_02: 'occasion_02', occasion_story_01_mobile: 'detail_main' };
async function fixture(mode: 'gtk' | 'faq' = 'gtk') {
  const template = getOnepageUiTemplate(mode === 'gtk' ? undefined : getOnepageUiTemplate().variants.faq, 'source');
  const image = await sharp({ create: { width: 24, height: 24, channels: 4, background: '#53758a' } }).webp({ lossless: true }).toBuffer();
  const assetHash = sha(image);
  const slots = mode === 'faq' ? [...template.text_slots.filter(s => !/^faq_(question|answer)_/.test(s)), ...['01','02'].flatMap(n => [`faq_question_${n}`, `faq_answer_${n}`])] : template.text_slots;
  const text = Object.fromEntries(slots.map(slot => [slot, slot.startsWith('title_') ? 'Synthetic review example' : slot.startsWith('faq_question_') ? 'Is this a synthetic mechanical fixture?' : 'Synthetic mechanical feedback test, without product evidence or creative approval.']));
  const bound = bindOnepageUiTemplate(template.version, { text, assets: Object.fromEntries(template.asset_slots.map(slot => [slot, `assets/${assetHash}.webp`])), ...(mode === 'faq' ? { faq_count: 2 } : {}) });
  const canonicalSlots = template.asset_slots.map(slot => Object.hasOwn(aliases, slot) ? aliases[slot as keyof typeof aliases] : slot);
  const input: DirectPreviewInput = { html: bound.html, brand: 'pawfecthouse', templateAssetBindings: aliases, identity: {
    jobId: 'synthetic-direct-preview', contentRevision: 3, inputHash: sha('synthetic-only'), boundHtmlHash: sha(bound.html), templateVersion: template.version,
    assetHashes: Object.fromEntries(canonicalSlots.map(slot => [slot, assetHash])), text,
  } };
  return { input, bound, image, assetHash };
}

test('direct review appends vetted controls only, binds exact V2 identity and script CSP for GTK/FAQ', async () => {
  const runtimeBefore = readFileSync(new URL('../public/onepage-review.js', import.meta.url));
  const cssBefore = readFileSync(new URL('../public/onepage-review.css', import.meta.url));
  for (const mode of ['gtk', 'faq'] as const) {
    const f = await fixture(mode), before = structuredClone(f.input), result = createDirectPreview(f.input);
    assert.deepEqual(f.input, before, 'Caller input must not be mutated');
    const position = f.input.html.search(/<\/body\s*>/i);
    assert.equal(result.html.slice(0, position), f.input.html.slice(0, position));
    assert.ok(result.html.endsWith(f.input.html.slice(position)));
    assert.equal(result.manifest.task_id, f.input.identity.jobId);
    assert.equal(result.manifest.content_version, '3');
    assert.equal(result.manifest.render_hash, sha(f.input.html));
    const m = result.manifest as any;
    assert.deepEqual(m.v2_identity.assetHashes, f.input.identity.assetHashes);
    assert.deepEqual(m.v2_identity.templateAssetBindings, aliases);
    assert.equal(m.asset_manifest.find((a: any) => a.slot === 'occasion_story_01').asset_id, `occasion_01@sha256:${f.assetHash}`);
    assert.ok(m.asset_manifest.every((a: any) => a.asset_identity_type === 'v2_content_addressed_slot' && a.registered_asset_id === null));
    assert.ok(!Object.hasOwn(m.v2_identity, 'text'), 'Copy-only envelope need not repeat all page text');
    const runtime = result.html.match(/<script id="onepage-review-runtime">([\s\S]*?)<\/script>/)![1];
    assert.ok(result.csp.includes(`script-src 'sha256-${createHash('sha256').update(runtime).digest('base64')}'`));
    assert.ok(result.csp.includes("sandbox allow-scripts;"));
    assert.ok(!result.csp.includes('allow-same-origin'));
    assert.ok(result.csp.includes("connect-src 'none'; form-action 'none'"));
    assert.ok(runtime.includes('onepage_get_state with detail=full'));
    assert.ok(runtime.includes('onepage_get_rule_or_evidence'));
    assert.ok(runtime.includes('onepage_revision'));
    assert.ok(result.html.includes(cssBefore.toString()));
  }
  assert.deepEqual(readFileSync(new URL('../public/onepage-review.js', import.meta.url)), runtimeBefore);
  assert.deepEqual(readFileSync(new URL('../public/onepage-review.css', import.meta.url)), cssBefore);
});

test('direct review rejects stale bound bytes, missing/unused hashes, unsafe maps and unknown template identity', async () => {
  const { input } = await fixture();
  const reject = (mutate: (value: DirectPreviewInput) => void) => { const value = structuredClone(input); mutate(value); assert.throws(() => createDirectPreview(value)); };
  reject(v => { v.html += ' '; });
  reject(v => { delete v.identity.assetHashes.banner_desktop; });
  reject(v => { v.identity.assetHashes.foreign_slot = sha('foreign'); });
  reject(v => { v.templateAssetBindings.occasion_story_01 = 'unknown'; });
  reject(v => { v.identity.templateVersion = 'unverified-template'; });
  reject(v => { v.brand = 'unknown'; });
  reject(v => { v.identity.contentRevision = 0; });
  reject(v => { v.templateAssetBindings = JSON.parse('{"__proto__":"x"}'); });
});

async function pageMetrics(page: Page) {
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(image => image.decode())); });
  return page.evaluate(() => ({
    canonical: document.querySelector('.uid-product-content-container')!.outerHTML,
    scrollWidth: document.documentElement.scrollWidth,
    nodes: [...document.querySelectorAll('.uid-product-content-container > *,[data-text-slot],[data-asset-slot]')].map(node => {
      const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, font: style.fontFamily, color: style.color, display: style.display };
    }),
    missingImages: [...document.images].filter(image => !image.complete || !image.naturalWidth).length,
    fontsLoaded: document.fonts.status,
  }));
}

for (const mode of ['gtk', 'faq'] as const) test(`actual sandboxed ${mode} browser supports direct image/text/section feedback and responsive exact mapping without canonical changes`, { timeout: 90_000 }, async () => {
  const f = await fixture(mode), result = createDirectPreview(f.input), requests: { path: string; method: string }[] = [];
  const server = createServer((req, res) => {
    requests.push({ path: req.url!, method: req.method! });
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/review.html') { res.setHeader('Content-Security-Policy', result.csp); res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(result.html); }
    else if (req.url === '/baseline.html') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(f.bound.html); }
    else if (req.url === '/styles.css') { res.setHeader('Content-Type', 'text/css'); res.end(f.bound.css); }
    else if (req.url === `/assets/${f.assetHash}.webp`) { res.setHeader('Content-Type', 'image/webp'); res.end(f.image); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', deviceScaleFactor: 1 });
    const external: string[] = [], failures: string[] = [];
    await context.route('**/*', route => { if (route.request().url().startsWith(origin + '/')) return route.continue(); external.push(route.request().url()); return route.abort(); });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => failures.push(error.message));
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(origin + '/baseline.html'); const before = await pageMetrics(page);
      await page.goto(origin + '/review.html'); const after = await pageMetrics(page);
      assert.deepEqual(after, before, `Review controls must preserve all canonical DOM/geometry/styles at ${width}px`);
      assert.equal(after.missingImages, 0); assert.equal(after.fontsLoaded, 'loaded');
      await page.waitForSelector('#onepage-review-controls');
      const ui = page.locator('#onepage-review-controls');
      assert.equal(await ui.locator('#status').textContent(), 'Bản nháp chỉ ở trang này. Chưa gửi sang chat.');
      await page.locator('[data-asset-slot="banner_desktop"]').click({ force: true, position: { x: 30, y: 30 } });
      assert.match(await ui.locator('#quick-chips').textContent() || '', new RegExp(width === 1280 ? 'image:banner_desktop' : 'image:banner_mobile'));
      await page.locator('[data-text-slot="title_01"]').click({ force: true });
      await ui.locator('#quick-text').fill('Adjust only these selected synthetic elements.');
      await ui.locator('#quick-add').click();
      let value = await ui.locator('#prompt').inputValue(), envelope = JSON.parse(value.slice(value.indexOf('\n\n') + 2));
      assert.equal(envelope.v2_identity.jobId, f.input.identity.jobId);
      assert.equal(envelope.v2_identity.inputHash, f.input.identity.inputHash);
      assert.equal(envelope.groups[0].viewport, width === 1280 ? 'desktop' : 'mobile');
      assert.equal(envelope.groups[0].elements.length, 2);
      assert.equal(envelope.groups[0].elements.find((e: any) => e.kind === 'image').checksum, 'sha256:' + f.assetHash);
      assert.equal(envelope.groups[0].elements.find((e: any) => e.kind === 'text').text, f.input.identity.text.title_01);
      await ui.locator('#panel').evaluate((element: HTMLDetailsElement) => { element.open = true; });
      await ui.locator('#kind').selectOption('section');
      await ui.locator('#panel').evaluate((element: HTMLDetailsElement) => { element.open = false; });
      await page.locator('[data-text-slot="title_02"]').click();
      await ui.locator('#quick-text').fill('Preserve all other sections.');
      await ui.locator('#quick-add').click();
      value = await ui.locator('#prompt').inputValue(); envelope = JSON.parse(value.slice(value.indexOf('\n\n') + 2));
      assert.equal(envelope.groups.length, 2); assert.equal(envelope.groups[1].elements[0].kind, 'section');
      assert.ok(envelope.groups[1].section_elements.some((e: any) => e.id === 'text:title_02'));
      await ui.locator('#quick-copy').click();
      await page.waitForFunction(() => document.querySelector('#onepage-review-controls')!.shadowRoot!.querySelector('#status')!.textContent!.includes('Clipboard'));
      assert.equal(await ui.locator('#prompt').inputValue(), value);
      assert.ok(value.includes('does not authorize approval, Train, publication'));
      await page.locator('[data-text-slot="title_01"]').evaluate(node => { node.textContent += ' stale'; });
      await page.waitForFunction(() => (document.querySelector('#onepage-review-controls')!.shadowRoot!.querySelector('#copy') as HTMLButtonElement).disabled);
      assert.equal(await ui.locator('#prompt').inputValue(), '');
      assert.match(await ui.locator('#status').textContent() || '', /output\/inventory/);
    }
    assert.deepEqual(external, []); assert.deepEqual(failures, []);
    assert.ok(requests.every(request => request.method === 'GET'), 'Copy controls must not submit any mutation');
    assert.ok(requests.some(request => request.path === '/styles.css'));
    assert.ok(requests.some(request => request.path === `/assets/${f.assetHash}.webp`));
    await context.close();
  } finally { await browser.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
