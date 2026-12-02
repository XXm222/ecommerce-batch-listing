const test = require('node:test');
const assert = require('node:assert/strict');
const { judgeDouyinBrandEvidence } = require('../dist-electron/electron/platforms/douyin-brand-evidence.js');

const expected = {
  internalShopId: 'shop-internal-1',
  boundPlatformShopId: '216893465',
  leafId: '1000007177',
  targetLabel: '示例品牌',
  now: '2026-12-01T00:00:00.000Z',
  maxAgeMs: 60_000,
};

function evidence(overrides = {}) {
  return {
    version: 1,
    internalShopId: expected.internalShopId,
    platformShopId: expected.boundPlatformShopId,
    leafId: expected.leafId,
    observedAt: '2026-11-30T23:59:30.000Z',
    targetLabel: expected.targetLabel,
    visibleLabels: ['示例品牌', '另一品牌'],
    candidate: { label: '示例品牌', businessId: '9007199254740993123' },
    source: { kind: 'platform_response_observation', field: 'data.options[0].value_id' },
    ...overrides,
  };
}

test('完整品牌证据只达到结构有效，当前契约绝不允许写入 profile', () => {
  const out = judgeDouyinBrandEvidence(evidence(), expected);
  assert.equal(out.evidenceStatus, 'structurally_valid');
  assert.equal(out.canWriteProfile, false);
  assert.deepEqual(out.reasonCodes, ['unsupported_profile_target']);
  assert.equal(out.evidence.candidate.businessId, '9007199254740993123');
});

test('只读页面探针或缺业务 ID 只能记录不完整证据', () => {
  const out = judgeDouyinBrandEvidence(
    evidence({ candidate: { label: '示例品牌', businessId: null }, source: { kind: 'visible_probe', field: null } }),
    expected,
  );
  assert.equal(out.evidenceStatus, 'incomplete');
  assert.equal(out.canWriteProfile, false);
});

test('店铺、叶子、时间、候选关联不一致一律 fail-closed', () => {
  const cases = [
    [evidence({ internalShopId: 'other' }), 'internal_shop_mismatch'],
    [evidence({ platformShopId: 'other' }), 'platform_shop_mismatch'],
    [evidence({ leafId: '1000007188' }), 'leaf_mismatch'],
    [evidence({ observedAt: '2026-11-30T23:50:00.000Z' }), 'invalid_or_expired_time'],
    [evidence({ visibleLabels: ['另一品牌'] }), 'candidate_not_uniquely_visible'],
    [evidence({ visibleLabels: ['示例品牌', '示例品牌'] }), 'candidate_not_uniquely_visible'],
  ];
  for (const [input, reason] of cases) {
    const out = judgeDouyinBrandEvidence(input, expected);
    assert.equal(out.evidenceStatus, 'invalid');
    assert.ok(out.reasonCodes.includes(reason));
    assert.equal(out.canWriteProfile, false);
  }
});

test('敏感载荷、未知字段和不可信来源字段不能持久化', () => {
  for (const input of [
    evidence({ token: 'secret' }),
    evidence({ source: { kind: 'platform_response_observation', field: null } }),
    evidence({ candidate: { label: '示例品牌', businessId: '' } }),
  ]) {
    const out = judgeDouyinBrandEvidence(input, expected);
    assert.equal(out.canWriteProfile, false);
    assert.notEqual(out.evidenceStatus, 'structurally_valid');
  }
});
