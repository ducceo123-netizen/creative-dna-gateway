import test from 'node:test';
import assert from 'node:assert/strict';
import {expandStageContextWire,sha256} from './common.mjs';

function fixture(){
 const value='Exact unknown rule: café / ~.\n'.repeat(40);
 const context={schemaVersion:'uid-brands-v2.stage-context/1',snapshotHash:'0'.repeat(64),stage:'research',templateMode:null,
  data:{portable_quality_playbook:{rules:{'a/b~c':['source-only',value]}}},
  templateContextRecords:[{paths:['/ui_mapping_templates/gtk/portable_quality_playbook'],value:{rules:{'a/b~c':['template-only',null]}}}],
  coverage:{requiredRuleIds:['rule'],ruleHashes:{rule:'1'.repeat(64)}},
  receipt:{snapshotHash:'0'.repeat(64),stage:'research',templateMode:null,bundleHash:'2'.repeat(64),coverageRef:'#/coverage',
   valueAliases:{schemaVersion:'uid-brands-v2.value-aliases/1',entries:[{path:'#/templateContextRecords/0/value/rules/a~1b~0c/1',source:'#/data/portable_quality_playbook/rules/a~1b~0c/1',sha256:sha256(JSON.stringify(value))}]}}};
 return context;
}
test('standalone decoder expands escaped same-response array references and old coverage-only format',()=>{
 const wire=fixture(),before=structuredClone(wire),full=expandStageContextWire(wire);
 assert.deepEqual(wire,before);assert.equal(full.templateContextRecords[0].value.rules['a/b~c'][1],wire.data.portable_quality_playbook.rules['a/b~c'][1]);
 assert.equal(full.templateContextRecords[0].value.rules['a/b~c'].length,2);assert.equal(full.receipt.valueAliases,undefined);assert.equal(full.receipt.coverageRef,undefined);
 assert.deepEqual(full.receipt.ruleHashes,wire.coverage.ruleHashes);
 const old=structuredClone(full);delete old.receipt.requiredRuleIds;delete old.receipt.ruleHashes;old.receipt.coverageRef='#/coverage';
 assert.deepEqual(expandStageContextWire(old),full);
});
test('standalone decoder rejects external/chained/prototype/overlapping pointers and changed source hashes',()=>{
 const cases=[v=>v.receipt.valueAliases.entries[0].source='https://example.com/data',
  v=>v.receipt.valueAliases.entries[0].source=v.receipt.valueAliases.entries[0].path,
  v=>v.receipt.valueAliases.entries[0].path='#/templateContextRecords/00/value/rules/a~1b~0c/1',
  v=>v.receipt.valueAliases.entries[0].source='#/data/portable_quality_playbook/rules/__proto__',
  v=>v.receipt.valueAliases.entries.push(structuredClone(v.receipt.valueAliases.entries[0])),
  v=>v.data.portable_quality_playbook.rules['a/b~c'][1]+='changed',
  v=>v.templateContextRecords[0].value.rules['a/b~c'][1]='not a placeholder',
  v=>v.receipt.valueAliases.entries=Array.from({length:65},()=>v.receipt.valueAliases.entries[0])];
 for(const mutate of cases){const value=fixture();mutate(value);assert.throws(()=>expandStageContextWire(value),/INVALID_WIRE_CONTEXT/);}
 const cycle=fixture();cycle.data.cycle=cycle.data;assert.throws(()=>expandStageContextWire(cycle),/INVALID_WIRE_CONTEXT/);
 const unsafe=fixture();unsafe.data.extra=JSON.parse('{"__proto__":true}');assert.throws(()=>expandStageContextWire(unsafe),/INVALID_WIRE_CONTEXT/);
});
test('standalone final byte bound includes duplicated restored coverage metadata',()=>{
 const wire=fixture();delete wire.receipt.valueAliases;
 const size=Buffer.byteLength(JSON.stringify(wire));wire.padding='x'.repeat(8*1024*1024-size-32);
 assert.throws(()=>expandStageContextWire(wire),/INVALID_WIRE_CONTEXT/);
});
