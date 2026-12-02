const test = require('node:test');
const assert = require('node:assert/strict');
const {
  judgeDouyinAsyncCheckEvidence,
  asyncCheckVerdictToBackendCheck,
} = require('../dist-electron/electron/platforms/douyin-async-check-evidence.js');

const expected = {
  origin: 'https://fxg.jinritemai.com',
  path: '/product/tproduct/asyncCheck',
  method: 'POST',
  tabId: 42,
  platformShopId: '216893465',
  leafId: '1000010524',
  formRevision: 'revision-7',
  formRevisionAt: '2026-12-01T08:00:00.000Z',
};

function evidence(overrides = {}) {
  return {
    source: 'site-network-observation',
    origin: expected.origin,
    path: expected.path,
    method: expected.method,
    httpStatus: 200,
    businessCode: 0,
    observedAt: '2026-12-01T08:00:01.000Z',
    requestId: 'request-1',
    tabId: expected.tabId,
    platformShopId: expected.platformShopId,
    leafId: expected.leafId,
    formRevision: expected.formRevision,
    ...overrides,
  };
}

test('完整且绑定当前表单的数字 code 0 才判为通过', () => {
  const result = judgeDouyinAsyncCheckEvidence(evidence(), expected);
  assert.equal(result.status, 'passed');
  assert.equal(result.checkedAt, '2026-12-01T08:00:01.000Z');
});

test('同一可信请求的非零业务码判为失败', () => {
  const result = judgeDouyinAsyncCheckEvidence(evidence({ businessCode: 40001, message: '标题不能为空' }), expected);
  assert.equal(result.status, 'failed');
  assert.equal(result.evidence.businessCode, 40001);
});

test('字符串 code、缺 requestId 或缺表单版本全部不可用', () => {
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ businessCode: '0' }), expected).status, 'unavailable');
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ requestId: null }), expected).status, 'unavailable');
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ formRevision: null }), expected).status, 'unavailable');
});

test('错站点、相似路径、错误方法、店铺、类目或标签页均不能借用', () => {
  for (const patch of [
    { origin: 'https://example.invalid' },
    { path: '/product/tproduct/asyncCheckOther' },
    { method: 'GET' },
    { tabId: 43 },
    { platformShopId: 'other-shop' },
    { leafId: 'other-leaf' },
  ]) assert.equal(judgeDouyinAsyncCheckEvidence(evidence(patch), expected).status, 'unavailable');
});

test('旧检查、表单变化、HTTP失败与无效时间不放行', () => {
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ observedAt: '2026-12-01T07:59:59.000Z' }), expected).status, 'unavailable');
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ formChangedAt: '2026-12-01T08:00:02.000Z' }), expected).status, 'unavailable');
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ httpStatus: 500 }), expected).status, 'unavailable');
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ observedAt: 'not-a-time' }), expected).status, 'unavailable');
});

test('没有网络证据时，面板提示不能被误认成检查通过', () => {
  const result = judgeDouyinAsyncCheckEvidence(null, expected);
  assert.equal(result.status, 'unavailable');
});

test('空白或畸形上下文和非有限状态码一律不可用', () => {
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence(), { ...expected, platformShopId: '' }).status, 'unavailable');
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ businessCode: NaN }), expected).status, 'unavailable');
  assert.equal(judgeDouyinAsyncCheckEvidence(evidence({ businessCode: Infinity }), expected).status, 'unavailable');
});

test('证据判定投影为最小 backendCheck，不携带站点敏感上下文', () => {
  const passed = judgeDouyinAsyncCheckEvidence(evidence({ message: 'token=secret&shop=216893465' }), expected);
  const failed = judgeDouyinAsyncCheckEvidence(evidence({ businessCode: 40001 }), expected);
  const unavailable = judgeDouyinAsyncCheckEvidence(null, expected);
  const input = Object.freeze(passed);
  assert.deepEqual(asyncCheckVerdictToBackendCheck(input), {
    key: 'douyin_async_check', label: '抖店站点填写检查', stage: 'pre_save', status: 'passed',
    checkedAt: '2026-12-01T08:00:01.000Z',
    message: '已收到匹配当前表单的站点 asyncCheck 成功证据；不代表草稿已保存或发布审核通过',
  });
  assert.equal(asyncCheckVerdictToBackendCheck(failed).status, 'failed');
  const unchecked = asyncCheckVerdictToBackendCheck(unavailable);
  assert.equal(unchecked.status, 'not_checked');
  assert.equal('checkedAt' in unchecked, false);
  assert.doesNotMatch(JSON.stringify(asyncCheckVerdictToBackendCheck(passed)), /secret|216893465|request-1|revision-7/);
});

test('畸形 verdict 不会被投影成通过或失败', () => {
  for (const verdict of [undefined, {}, { status: 'passed' }, { status: 'failed', checkedAt: 'bad-time' }, { status: 'unknown' }]) {
    assert.equal(asyncCheckVerdictToBackendCheck(verdict).status, 'not_checked');
  }
});
