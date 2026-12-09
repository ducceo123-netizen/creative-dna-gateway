import test from 'node:test';
import assert from 'node:assert/strict';
import { presentPreview, previewLinks } from './preview-links.ts';

const origin='https://example.test',jobId='2fa1211e-f71a-45b0-b398-7902201b12ab',inputHash='a'.repeat(64);
const state={jobId,state:'READY',contentRevision:3,render:{inputHash,contentRevision:3,previewBundle:{inputHash,contentRevision:3},visualQcPerformed:false}};
test('current public render offers an exact clickable page without mutating its state or approvals',()=>{
  const before=structuredClone(state),result=presentPreview('onepage_get_state',state,origin,true);
  assert.equal(result.render.previewUrl,`${origin}/v2/jobs/${jobId}/previews/${inputHash}/review.html`);
  assert.match(result.render.feedbackInstruction,/onepage_revision/);assert.equal(result.render.visualQcPerformed,false);
  assert.deepEqual(state,before);
  assert.equal(presentPreview('onepage_submit_research',{validation:{status:'PASS'},state},origin,true).state.render.previewUrl,result.render.previewUrl);
});
test('missing render, untrusted rule data and private identities never become public preview links',()=>{
  assert.equal(previewLinks({...state,render:null},origin,true),undefined);
  assert.equal(previewLinks({...state,state:'CANCELLED'},origin,true),undefined);
  assert.equal(previewLinks({...state,contentRevision:4},origin,true),undefined);
  assert.equal(previewLinks({...state,render:{inputHash,previewBundle:{inputHash:'b'.repeat(64)}}},origin,true),undefined);
  assert.equal(previewLinks({...state,jobId:'../escape'},origin,true),undefined);
  assert.equal(presentPreview('onepage_get_rule_or_evidence',state,origin,true),state);
  const privateResult=presentPreview('onepage_get_state',state,origin,false);
  assert.equal(privateResult.render.previewUrl,undefined);assert.equal(privateResult.render.previewAccess,'same-owner-bearer-required');
});
