const test = require('node:test');
const assert = require('node:assert/strict');
const {
  collectDouyinAsyncCheckResponse,
  toEvidence,
} = require('../dist-electron/electron/platforms/douyin-async-check-collector.js');
const {
  judgeDouyinAsyncCheckEvidence,
} = require('../dist-electron/electron/platforms/douyin-async-check-evidence.js');

const expected = {
  tabId: 42,
  shopId: '216893465',
  leafId: '1000010524',
  formRevision: 'revision-7',
  formRevisionAt: '2026-12-01T08:00:00.000Z',
};

/** 采集契约的一条响应；默认就是「同标签页同店铺同叶子同版本」的正常样本 */
function observation(overrides = {}) {
  return {
    tabId: 42,
    origin: 'https://fxg.jinritemai.com',
    path: '/product/tproduct/asyncCheck',
    method: 'post',
    requestId: 'request-1',
    shopId: '216893465',
    leafId: '1000010524',
    formRevision: 'revision-7',
    observedAt: '2026-12-01T08:00:01.000Z',
    httpStatus: 200,
    bodyCode: 0,
    ...overrides,
  };
}

function codes(result) {
  assert.equal(result.status, 'unavailable', `预期 unavailable，实际 ${result.status}`);
  return result.reasonCodes;
}

test('正常采集：同标签页同店铺同叶子同表单版本的响应被接受', () => {
  const result = collectDouyinAsyncCheckResponse(observation(), expected);
  assert.equal(result.status, 'collected');
  assert.deepEqual(result.observation, {
    tabId: 42,
    origin: 'https://fxg.jinritemai.com',
    path: '/product/tproduct/asyncCheck',
    method: 'POST',
    requestId: 'request-1',
    shopId: '216893465',
    leafId: '1000010524',
    formRevision: 'revision-7',
    observedAt: '2026-12-01T08:00:01.000Z',
    httpStatus: 200,
    bodyCode: 0,
  });
});

test('错店：其他店铺的响应不能被借用', () => {
  const result = collectDouyinAsyncCheckResponse(observation({ shopId: '999999' }), expected);
  assert.ok(codes(result).includes('shop_mismatch'));
});

test('错叶子：其他类目的响应不能被借用', () => {
  const result = collectDouyinAsyncCheckResponse(observation({ leafId: '2000020000' }), expected);
  assert.ok(codes(result).includes('leaf_mismatch'));
});

test('错标签页与旧表单版本同样拒绝', () => {
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation({ tabId: 43 }), expected)).includes('tab_mismatch'));
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation({ formRevision: 'revision-6' }), expected)).includes('form_revision_mismatch'));
});

test('缺 requestId：请求与响应无法可靠配对时拒绝', () => {
  for (const requestId of [null, '', '   ', undefined]) {
    const result = collectDouyinAsyncCheckResponse(observation({ requestId }), expected);
    assert.ok(codes(result).includes('missing_request_id'));
  }
});

test('异常时间：无法解析、早于表单版本、落在未来都拒绝', () => {
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation({ observedAt: 'not-a-time' }), expected)).includes('invalid_observed_at'));
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation({ observedAt: '2026-12-01T07:59:59.000Z' }), expected)).includes('stale_observation'));
  const future = collectDouyinAsyncCheckResponse(
    observation({ observedAt: '2026-12-01T08:00:09.000Z' }),
    { ...expected, now: '2026-12-01T08:00:05.000Z' },
  );
  assert.ok(codes(future).includes('future_observation'));
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation(), { ...expected, formRevisionAt: 'bad-time' })).includes('invalid_expected_context'));
});

test('HTTP 非 200：失败响应不给采集通过', () => {
  for (const httpStatus of [500, 404, 0, null, '200']) {
    const result = collectDouyinAsyncCheckResponse(observation({ httpStatus }), expected);
    assert.ok(codes(result).includes('http_not_ok'));
  }
});

test('非数字业务码与畸形入参不给采集通过', () => {
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation({ bodyCode: '0' }), expected)).includes('invalid_body_code'));
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation({ bodyCode: NaN }), expected)).includes('invalid_body_code'));
  assert.ok(codes(collectDouyinAsyncCheckResponse(null, expected)).includes('malformed_observation'));
  assert.ok(codes(collectDouyinAsyncCheckResponse([], expected)).includes('malformed_observation'));
  assert.ok(codes(collectDouyinAsyncCheckResponse(observation({ origin: '' }), expected)).includes('invalid_route'));
});

test('采集结果可以原样交给判定函数，字段改名但判定规则不变', () => {
  const collected = collectDouyinAsyncCheckResponse(observation(), expected);
  const evidence = toEvidence(collected);
  assert.equal(evidence.platformShopId, '216893465');
  assert.equal(evidence.businessCode, 0);
  const judged = judgeDouyinAsyncCheckEvidence(evidence, {
    origin: 'https://fxg.jinritemai.com',
    path: '/product/tproduct/asyncCheck',
    method: 'POST',
    tabId: 42,
    platformShopId: '216893465',
    leafId: '1000010524',
    formRevision: 'revision-7',
    formRevisionAt: '2026-12-01T08:00:00.000Z',
  });
  assert.equal(judged.status, 'passed');
});

test('采集未通过时 toEvidence 返回 null，不会被误投影成通过', () => {
  const rejected = collectDouyinAsyncCheckResponse(observation({ shopId: 'other-shop' }), expected);
  assert.equal(toEvidence(rejected), null);
  assert.equal(toEvidence(null), null);
  assert.equal(toEvidence(undefined), null);
  assert.equal(toEvidence({ status: 'collected' }), null);
  assert.equal(judgeDouyinAsyncCheckEvidence(toEvidence(rejected), {
    origin: 'https://fxg.jinritemai.com',
    path: '/product/tproduct/asyncCheck',
    method: 'POST',
    tabId: 42,
    platformShopId: '216893465',
    leafId: '1000010524',
    formRevision: 'revision-7',
    formRevisionAt: '2026-12-01T08:00:00.000Z',
  }).status, 'unavailable');
});

test('采集是纯函数：冻结的入参不会被改写', () => {
  const frozen = Object.freeze(observation());
  const frozenExpected = Object.freeze({ ...expected });
  const result = collectDouyinAsyncCheckResponse(frozen, frozenExpected);
  assert.equal(result.status, 'collected');
  assert.equal(frozen.shopId, '216893465');
  assert.equal(frozenExpected.formRevision, 'revision-7');
  assert.equal(toEvidence(result).formRevision, 'revision-7');
});
