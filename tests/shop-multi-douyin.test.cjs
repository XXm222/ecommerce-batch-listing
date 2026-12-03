const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../dist-electron/electron/store.js');
const { ShopService } = require('../dist-electron/electron/shop-service.js');

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-shop-multi-'));
  const store = await Store.open(directory);
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const service = new ShopService(
    store,
    async (password) => `cipher:${password}`,
    () => false,
  );
  return { store, service };
}

test('同一个手机号可以保存两家抖店：靠店铺编号区分', async (t) => {
  const { store, service } = await fixture(t);
  const dunlop = await service.save({
    name: '邓禄普Dunlop官方旗舰店',
    account: '19158222740',
    password: '',
    platform: 'douyin',
    loginMode: 'sms',
    douyinShopId: '216893465',
  });
  const linglong = await service.save({
    name: '玲珑轮胎官方旗舰店',
    account: '19158222740',
    password: '',
    platform: 'douyin',
    loginMode: 'sms',
  });
  assert.equal(dunlop.douyinShopId, '216893465');
  assert.notEqual(dunlop.id, linglong.id);
  // 第二条先保存、后核对：绑定编号后两条并存，且都记得住。
  const bound = store.bindDouyinShop(linglong.id, { shopId: '220000001', name: '玲珑轮胎官方旗舰店' });
  assert.equal(bound.douyinShopId, '220000001');
  assert.ok(bound.douyinBoundAt);
  const shops = store.all('shops');
  assert.equal(shops.length, 2);
  assert.deepEqual(
    shops.map((s) => s.douyinShopId).sort(),
    ['216893465', '220000001'],
  );
});

test('同一个店铺编号不允许挂在两条记录上', async (t) => {
  const { store, service } = await fixture(t);
  const dunlop = await service.save({
    name: '邓禄普Dunlop官方旗舰店',
    account: '19158222740',
    password: '',
    platform: 'douyin',
    loginMode: 'sms',
    douyinShopId: '216893465',
  });
  const other = await service.save({
    name: '玲珑轮胎官方旗舰店',
    account: '19158222740',
    password: '',
    platform: 'douyin',
    loginMode: 'sms',
    douyinShopId: '220000001',
  });
  assert.throws(
    () => store.bindDouyinShop(other.id, { shopId: '216893465' }),
    /已经绑定在「邓禄普Dunlop官方旗舰店」/,
  );
  // 编号相同直接再保存一条也要被拦住。
  await assert.rejects(
    service.save({
      name: '重复的店',
      account: '19158222740',
      password: '',
      platform: 'douyin',
      loginMode: 'sms',
      douyinShopId: '216893465',
    }),
    /已经保存过/,
  );
  assert.equal(store.all('shops').length, 2);
  assert.equal(dunlop.douyinShopId, '216893465');
});

test('同号两条都还没编号时拒绝新增，避免之后互相抢', async (t) => {
  const { service } = await fixture(t);
  await service.save({
    name: '邓禄普Dunlop官方旗舰店',
    account: '19158222740',
    password: '',
    platform: 'douyin',
    loginMode: 'sms',
  });
  await assert.rejects(
    service.save({
      name: '玲珑轮胎官方旗舰店',
      account: '19158222740',
      password: '',
      platform: 'douyin',
      loginMode: 'sms',
    }),
    /还没绑定编号/,
  );
});

test('绑定是幂等的：同编号重复核对不刷新绑定时间', async (t) => {
  const { store, service } = await fixture(t);
  const shop = await service.save({
    name: '邓禄普Dunlop官方旗舰店',
    account: '19158222740',
    password: '',
    platform: 'douyin',
    loginMode: 'sms',
  });
  const first = store.bindDouyinShop(shop.id, { shopId: '216893465' });
  const second = store.bindDouyinShop(shop.id, { shopId: '216893465' });
  assert.equal(second.douyinBoundAt, first.douyinBoundAt);
  // 空编号不写坏数据，原样返回。
  const kept = store.bindDouyinShop(shop.id, { shopId: '   ' });
  assert.equal(kept.douyinShopId, '216893465');
});

test('其它平台仍然一个账号一条记录', async (t) => {
  const { service } = await fixture(t);
  await service.save({
    name: '邓禄普黑豆专卖店',
    account: '邓禄普:珠珠',
    password: 'p@ss',
    platform: 'pdd',
  });
  await assert.rejects(
    service.save({
      name: '同账号另一家店',
      account: '邓禄普:珠珠',
      password: 'p@ss',
      platform: 'pdd',
    }),
    /该账号已保存/,
  );
});
