const test = require('node:test');
const assert = require('node:assert/strict');

const { parseLiveRead, compareShopIdentity } = require('../dist-electron/electron/sandbox-live.js');

test('只读结果归一化：字符串 JSON、对象、坏数据都不炸', () => {
  const good = JSON.stringify({
    list: { code: 0, total: 78, firstShopId: '216893465' },
    shop: { name: '邓禄普Dunlop官方旗舰店', id: '216893465' },
  });
  assert.deepEqual(parseLiveRead(good), {
    code: 0,
    total: 78,
    shopName: '邓禄普Dunlop官方旗舰店',
    shopId: '216893465',
  });
  assert.deepEqual(parseLiveRead({ list: { code: 0, total: 3 } }), {
    code: 0,
    total: 3,
    shopName: null,
    shopId: null,
  });
  assert.deepEqual(parseLiveRead('not json'), { code: null, total: null, shopName: null, shopId: null });
  assert.deepEqual(parseLiveRead(null), { code: null, total: null, shopName: null, shopId: null });
});

test('店铺编号核对：一致才算通过，不一致直接判串店', () => {
  assert.equal(compareShopIdentity('216893465', '216893465').ok, true);
  const clash = compareShopIdentity('216893465', '999');
  assert.equal(clash.ok, false);
  assert.match(clash.detail, /疑似串店/);
  const unbound = compareShopIdentity('216893465', '');
  assert.equal(unbound.ok, false);
  assert.match(unbound.detail, /还没绑定编号/);
  const missing = compareShopIdentity(null, '216893465');
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /读不到/);
});

test('编号里带空格也能对上（后台字段偶尔带空白）', () => {
  assert.equal(compareShopIdentity(' 216893465 ', '216893465').ok, true);
});
