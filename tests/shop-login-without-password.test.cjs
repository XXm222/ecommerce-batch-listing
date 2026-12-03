const test = require('node:test');
const assert = require('node:assert/strict');

const { shopCanLoginWithoutPassword, shopNeedsPassword } = require('../dist-electron/src/domain.js');

test('抖店手机号：不需要密码，也不该被「待补充密码」挡住登录与核对', () => {
  assert.equal(shopCanLoginWithoutPassword('douyin', '19158222740'), true);
  assert.equal(shopCanLoginWithoutPassword('douyin', '19158222740', 'sms'), true);
  // 账号还没填完（空串）也算短信路径，避免刚打开弹窗就显示"待补充密码"
  assert.equal(shopCanLoginWithoutPassword('douyin', ''), true);
});

test('抖店邮箱登录仍然要密码', () => {
  assert.equal(shopCanLoginWithoutPassword('douyin', 'boss@example.com'), false);
  // 显式选了密码登录也不行（哪怕账号是不带 @ 的写法）
  assert.equal(shopCanLoginWithoutPassword('douyin', '19158222740', 'password'), false);
});

test('拼多多、淘宝一律要已保存密码', () => {
  assert.equal(shopCanLoginWithoutPassword('pdd', '邓禄普:珠珠'), false);
  assert.equal(shopCanLoginWithoutPassword('taobao', '邓禄普:珠珠'), false);
});

test('和「要不要填密码」保持同一套判定，不会自相矛盾', () => {
  const cases = [
    ['douyin', '19158222740'],
    ['douyin', 'boss@example.com'],
    ['pdd', '邓禄普:珠珠'],
    ['taobao', '邓禄普:珠珠'],
  ];
  for (const [platform, account] of cases) {
    assert.equal(
      shopCanLoginWithoutPassword(platform, account),
      !shopNeedsPassword(platform, account),
      `${platform}/${account} 两条判定应互补`,
    );
  }
});
