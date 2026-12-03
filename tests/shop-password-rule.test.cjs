const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { shopNeedsPassword } = require('../dist-electron/src/domain.js');
const { Store } = require('../dist-electron/electron/store.js');
const { ShopService } = require('../dist-electron/electron/shop-service.js');

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-shop-password-'));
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

test('添加店铺要不要密码：抖店手机号不要，抖店邮箱要，其它平台都要', () => {
  // 抖店手机号只能短信验证码登录，界面上不该再要密码。
  assert.equal(shopNeedsPassword('douyin', '19158222740'), false);
  // 抖店邮箱登录是另一条路径，必须填密码。
  assert.equal(shopNeedsPassword('douyin', 'boss@example.com'), true);
  // 拼多多、淘宝没有短信登录，一律要密码。
  assert.equal(shopNeedsPassword('pdd', '19158222740'), true);
  assert.equal(shopNeedsPassword('taobao', '19158222740'), true);
  // 还没输入账号时（抖店）先不显示密码框，输入邮箱后再出现。
  assert.equal(shopNeedsPassword('douyin', ''), false);
});

test('抖店手机号按短信登录保存：不传密码也能保存成功', async (t) => {
  const { service } = await fixture(t);
  const shop = await service.save({
    name: '邓禄普Dunlop官方旗舰店',
    account: '19158222740',
    password: '',
    platform: 'douyin',
    loginMode: 'sms',
  });
  assert.equal(shop.platform, 'douyin');
  assert.equal(shop.loginMode, 'sms');
  assert.equal(shop.credentialsSaved, false);
  assert.equal(shop.account, '19158222740');
});

test('抖店手机号如果既填了密码又选短信登录，明确报错而不是悄悄存', async (t) => {
  const { service } = await fixture(t);
  await assert.rejects(
    () =>
      service.save({
        name: '邓禄普Dunlop官方旗舰店',
        account: '19158222740',
        password: 'whatever',
        platform: 'douyin',
        loginMode: 'sms',
      }),
    /短信登录不保存密码/,
  );
});

test('抖店邮箱账号不给密码时仍然要求填密码，不会退化成短信登录', async (t) => {
  const { service } = await fixture(t);
  await assert.rejects(
    () =>
      service.save({
        name: '邓禄普Dunlop官方旗舰店',
        account: 'boss@example.com',
        password: '',
        platform: 'douyin',
        loginMode: 'password',
      }),
    /请填写密码/,
  );
});
