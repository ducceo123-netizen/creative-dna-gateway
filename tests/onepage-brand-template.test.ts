import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { attachOnepageUiTemplate, bindOnepageUiTemplate, getOnepageUiTemplate, getTemplateFile } from '../onepage-ui-template.ts';
import { buildOnepagePacket } from '../supabase/functions/_shared/onepage-packet.ts';
import { QUALITY_SCHEMA, sourceHashes, type QualityBundle, type QualityRule } from '../supabase/functions/_shared/creative-quality.ts';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const sharedPins = {
  gtk: { version: '2026-10-11.v3', html: 'fdab769e0b48f1b49abf1b558b4230eb36cc12b0e2b2e4264bf5a03478bbb4ad', css: '4671a41229fe5b3704d2825661f5ef1f7087500e513ddd2eb21eea3877291154', manifest: '259351b64f748aaee493c87f7f6c45f17f2efe61b3827d9aef412e5da93afab3' },
  faq: { version: '2026-11-11.faq.v2', html: '0fb614f28ea8fe5ecb0f9e03a23f4a100d73777b4c10dcb46954cfba7898b17e', css: 'b8ae1c670fdb11521394967eec678aa02b15922f5392726d929502661b7644d1', manifest: '538aa5439510428ac83d0d1d49f2eccc2b6c9d09cd769a5d74e341c2b1d49aa6' },
};

async function syntheticPacket(brand: string) {
  const dna = { brand: { slug: brand }, branch: { slug: 'onepage-system', version: 'synthetic', content_md: 'Synthetic mechanics only, not actual creative approval.', metadata: {} as Record<string, unknown> }, brand_dna: { slug: 'brand-dna', version: 'synthetic', content_md: brand + ' synthetic isolated brand fixture.', metadata: {} }, visual_references: [] };
  const categories: QualityRule['category'][] = ['content', 'typography', 'banner', 'proof', 'brand_style', 'delivery', 'workflow'];
  const rules: QualityRule[] = categories.map(category => ({ id: brand + '.' + category, key: category === 'delivery' ? 'delivery.mapping_format' : category === 'brand_style' ? 'brand.active_expression' : category, value: category === 'delivery' ? 'PNG' : category, instruction: 'Synthetic mechanics policy: ' + category, category, scope: { brands: [brand], branches: ['onepage-system'] }, sources: [{ node: category === 'brand_style' ? 'brand_dna' : 'branch', locator: 'synthetic fixture' }] }));
  rules.push({ ...rules.find(r => r.category === 'delivery')!, id: brand + '.package', key: 'delivery.final_package', value: 'WEBP_ASSETS_PLUS_ONE_PNG_MAPPING' });
  const bundle: QualityBundle = { schema_version: QUALITY_SCHEMA, revision: 'synthetic-1', source_hashes: await sourceHashes(dna), rules, references: [] };
  dna.branch.metadata.creative_quality_contract = bundle;
  return buildOnepagePacket(dna);
}

test('PawfectHouse complete manifests and attached metadata retain pre-adaptation bytes', () => {
  for (const pin of Object.values(sharedPins)) {
    const manifest = getOnepageUiTemplate(pin.version), source = getOnepageUiTemplate(pin.version, 'source') as any;
    assert.equal(sha(source.html), pin.html); assert.equal(sha(source.css), pin.css);
    // Captured before this change, not recomputed from the implementation under test.
    assert.equal(sha(JSON.stringify(manifest)), pin.manifest);
    assert.deepEqual(getOnepageUiTemplate(pin.version, 'manifest', {brand:'PawfectHouse',quality:{ignored:'PFH compatibility'}}),manifest);
  }
  const attached = attachOnepageUiTemplate({ resolved: { brand: 'pawfecthouse', branch: 'onepage-system' }, hard_gates: { product_truth: 'HARD' }, instruction: 'Synthetic preservation fixture.' }, 'pawfecthouse', 'onepage-system');
  assert.equal(sha(JSON.stringify(attached)), '18329dd7d660642b6f435750471d7f2a0b465dcb7a9653ee53dc72946ba4d1a2');
});

for (const brand of ['pawfecthouse', 'giftsoul', 'soulprise'] as const) test(`${brand}: authentic attachment preserves all UI bytes/versions/workflow and scopes only materials guidance`, async () => {
  const packet = await syntheticPacket(brand), before = structuredClone(packet);
  const attached = attachOnepageUiTemplate(packet, brand, 'onepage-system');
  assert.equal(attached.quality_execution_guard.status, 'COMPILED');
  assert.equal(attached.template_policy_compatibility.status, 'COMPATIBLE');
  assert.deepEqual(packet, before);
  for (const key of ['execution', 'hard_gates', 'assets', 'creative_quality_contract', 'brand_expression', 'packaging_contract'] as const) assert.deepEqual(attached[key], before[key]);
  for (const mode of ['gtk', 'faq'] as const) {
    const pin=sharedPins[mode],manifest = attached.ui_mapping_templates[mode];
    const base=getOnepageUiTemplate(pin.version),source=getOnepageUiTemplate(pin.version,'source',{brand,quality:packet.creative_quality_contract}) as any;
    assert.equal(manifest.version,pin.version);
    assert.equal(sha(source.html),pin.html);assert.equal(sha(source.css),pin.css);
    assert.equal(getTemplateFile(pin.version,'template.html')!.body,source.html);
    assert.equal(getTemplateFile(pin.version,'styles.css')!.body,source.css);
    assert.equal(manifest.brand_style,undefined);
    for(const key of ['sha256','scope','urls','variants','asset_slots','text_slots','layout_lock','canvas_gutter','binding','qa','verification','ui_content_contract'] as const) assert.deepEqual(manifest[key],base[key]);
    const {portable_quality_playbook,portable_quality_playbook_brand_scope,...unchanged}=manifest;
    const {portable_quality_playbook:_pack,portable_quality_playbook_brand_scope:_scope,...baseline}=base;
    assert.deepEqual(unchanged,baseline,'Only materials metadata may differ between brands');
    assert.equal(portable_quality_playbook.brand,brand);
    assert.equal(portable_quality_playbook.active_pawfecthouse_brand_style,brand==='pawfecthouse');
    if(brand!=='pawfecthouse'){
      assert.deepEqual(portable_quality_playbook,attached.portable_quality_playbook);
      assert.equal(portable_quality_playbook.reference_readiness.status,'NO_VERIFIED_VISUAL_STYLE_EXEMPLARS_IN_COMPILED_JOB');
      assert.doesNotMatch(JSON.stringify(portable_quality_playbook.rules.icons),/#FBDEBE|#924A3B/);
      assert.ok(!portable_quality_playbook.rules.icons.first_pass_qa.includes('correct_white_interior_details'));
      assert.match(portable_quality_playbook.rules.icons.store_reference,/target brand store/);
      assert.ok(!portable_quality_playbook.rules.banner.preferred_workflow.includes('inspect_true_pfh_reference_if_approved_and_available'));
      assert.match(portable_quality_playbook_brand_scope,/UI HTML\/CSS, typography, colors, geometry and versions remain the unchanged shared Onepage template/);
    }
    const text=Object.fromEntries(source.text_slots.map((slot:string)=>[slot,slot.startsWith('title_')?'Synthetic proof':'Synthetic fixture only.']));
    const assets=Object.fromEntries(source.asset_slots.map((slot:string)=>[slot,'assets/'+slot+'.webp']));
    const bound=bindOnepageUiTemplate(manifest.version,{text,assets,...(mode==='faq'?{faq_count:1}:{})});
    assert.equal(bound.css,source.css);assert.equal(bound.template_version,pin.version);assert.equal(bound.visual_qc_performed,false);
  }
  assert.deepEqual(attached.ui_mapping_template,attached.ui_mapping_templates.gtk);
  assert.equal(attached.template_policy_compatibility.faq_version,sharedPins.faq.version);
});

test('no brand UI theme version is available and internal materials context cannot supply CSS',()=>{
  for(const brand of ['giftsoul','soulprise']) for(const mode of ['gtk','faq']){
    const removed=`2026-12-08.${brand}.${mode}.v1`;
    assert.throws(()=>getOnepageUiTemplate(removed),/Unknown Onepage UI template version/);
    assert.equal(getTemplateFile(removed,'styles.css'),null);
  }
  assert.throws(()=>getOnepageUiTemplate(undefined,'manifest',{brand:'unknown'}),/UNSUPPORTED_ONEPAGE_BRAND/);
  const source=getOnepageUiTemplate(undefined,'source',{brand:'giftsoul',css:'body{color:red}'} as any) as any;
  assert.equal(sha(source.css),sharedPins.gtk.css);
  assert.throws(()=>bindOnepageUiTemplate(undefined,{text:{},assets:{},css:'body{color:red}'} as any),/INVALID_TEMPLATE_BINDINGS/);
});
