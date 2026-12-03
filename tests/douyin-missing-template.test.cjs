const test=require('node:test');
const assert=require('node:assert/strict');
const {DOUYIN_PROFILE_DEFAULTS, validateProfile}=require('../dist-electron/electron/platforms/douyin-profile.js');

test('换店铺搬商品：missingTemplate 默认 first，可切 fail', () => {
  assert.equal(DOUYIN_PROFILE_DEFAULTS.services.missingTemplate, 'first');
  const ok=JSON.parse(JSON.stringify(DOUYIN_PROFILE_DEFAULTS));
  ok.services.missingTemplate='fail';
  assert.deepEqual(validateProfile(ok).errors??[], []);
});

test('missingTemplate 只能是 first / fail', () => {
  const bad=JSON.parse(JSON.stringify(DOUYIN_PROFILE_DEFAULTS));
  bad.services.missingTemplate='sometimes';
  const out=validateProfile(bad);
  assert.ok((out.errors||[]).some((e)=>e.includes('missingTemplate')));
});
