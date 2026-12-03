const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../dist-electron/electron/store.js');

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-shop-delete-'));
  const store = await Store.open(directory);
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const shop = (id, name, account) => ({
    id,
    name,
    account,
    platform: 'douyin',
    loginMode: 'sms',
    credentialsSaved: false,
    createdAt: new Date().toISOString(),
  });
  return { store, shop };
}

test('删除店铺只删这一条，另一家店和密码都还在', async (t) => {
  const { store, shop } = await fixture(t);
  store.saveShop(shop('a', '邓禄普Dunlop官方旗舰店', '19158222740'), '');
  store.saveShop(shop('b', '玲珑轮胎官方旗舰店', '19158222740'), 'secret-b');
  assert.equal(store.all('shops').length, 2);

  store.deleteShop('a');
  const left = store.all('shops');
  assert.equal(left.length, 1);
  assert.equal(left[0].id, 'b');
  assert.equal(store.secret('b'), 'secret-b');
  assert.equal(store.secret('a'), '');
});

test('删不存在的店铺不抛错，也不影响别人的数据', async (t) => {
  const { store, shop } = await fixture(t);
  store.saveShop(shop('a', '邓禄普Dunlop官方旗舰店', '19158222740'), '');
  store.deleteShop('nope');
  assert.equal(store.all('shops').length, 1);
});

test('删掉后可以重新加回来（唯一性不会留残影）', async (t) => {
  const { store, shop } = await fixture(t);
  store.saveShop(shop('a', '邓禄普Dunlop官方旗舰店', '19158222740'), '');
  store.deleteShop('a');
  store.saveShop(shop('c', '邓禄普Dunlop官方旗舰店', '19158222740'), '');
  const left = store.all('shops');
  assert.equal(left.length, 1);
  assert.equal(left[0].id, 'c');
});
