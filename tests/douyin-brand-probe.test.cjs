const test = require('node:test');
const assert = require('node:assert/strict');
const { probeVisibleDouyinBrand } = require('../dist-electron/electron/platforms/douyin-brand-probe.js');

const shop = { id: 'internal-3c', name: '3C测试店', platform: 'douyin', douyinShopId: '216893465' };
function bridge(value) {
  return { calls: [], async eval(code) { this.calls.push(code); return value; } };
}

async function check(page) {
  const b = bridge(page);
  const result = await probeVisibleDouyinBrand(b, shop);
  assert.equal(b.calls.length, 1);
  assert.match(b.calls[0], /document\.querySelectorAll/);
  assert.doesNotMatch(b.calls[0], /\.click\(|fetch\(|XMLHttpRequest|dispatchEvent|setValue|navigate/);
  return result;
}

test('品牌探针：非3C页立即返回且只读', async () => {
  assert.deepEqual(await check({ origin: 'https://fxg.jinritemai.com', shopId: '216893465', leafId: '1000010524', state: 'not_3c_page' }), { status: 'not_3c_page', leafId: '1000010524' });
});
test('品牌探针：缺可见列表返回 unavailable', async () => {
  assert.deepEqual(await check({ origin: 'https://fxg.jinritemai.com', shopId: '216893465', leafId: '1000007177', state: 'unavailable', reason: '品牌候选列表未展开、隐藏或不可验证' }), { status: 'unavailable', reason: '品牌候选列表未展开、隐藏或不可验证' });
});
test('品牌探针：明确空候选不猜品牌', async () => {
  assert.deepEqual(await check({ origin: 'https://fxg.jinritemai.com', shopId: '216893465', leafId: '1000007177', state: 'empty' }), { status: 'empty' });
});
test('品牌探针：候选缺业务ID不能转为可用', async () => {
  assert.deepEqual(await check({ origin: 'https://fxg.jinritemai.com', shopId: '216893465', leafId: '1000007177', state: 'candidates', candidates: [{ label: '示例品牌', id: null }] }), { status: 'candidates_without_id', candidates: [{ label: '示例品牌', id: null }] });
});
test('品牌探针：页面属性未经业务语义证明时不返回 unique 或 multiple', async () => {
  assert.deepEqual(await check({ origin: 'https://fxg.jinritemai.com', shopId: '216893465', leafId: '1000007177', state: 'candidates', candidates: [{ label: '品牌A', id: null }] }), { status: 'candidates_without_id', candidates: [{ label: '品牌A', id: null }] });
  assert.deepEqual(await check({ origin: 'https://fxg.jinritemai.com', shopId: '216893465', leafId: '1000007177', state: 'candidates', candidates: [{ label: '品牌A', id: null }, { label: '品牌B', id: null }] }), { status: 'candidates_without_id', candidates: [{ label: '品牌A', id: null }, { label: '品牌B', id: null }] });
});

test('品牌探针：候选投影为空 fail-closed，不借用其他页面结果', async () => {
  const result = await check({ origin: 'https://fxg.jinritemai.com', shopId: '216893465', leafId: '1000007177', state: 'candidates', candidates: [] });
  assert.equal(result.status, 'unavailable');
});
test('品牌探针：店铺身份不一致 fail-closed', async () => {
  const result = await check({ origin: 'https://fxg.jinritemai.com', shopId: 'other', leafId: '1000007177', state: 'candidates', candidates: [{ label: '品牌A', id: '101' }] });
  assert.equal(result.status, 'unavailable');
});
