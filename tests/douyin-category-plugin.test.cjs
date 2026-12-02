const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getDouyinCategoryPlugin,
  listDouyinCategoryPlugins,
} = require('../dist-electron/electron/platforms/douyin-category-plugin.js');
const { DOUYIN_PROFILE_DEFAULTS } = require('../dist-electron/electron/platforms/douyin-profile.js');

test('generic 插件不猜轮胎属性', () => {
  const plugin = getDouyinCategoryPlugin('generic');
  assert.deepEqual(plugin.deriveAttributes({
    product: { title: '205/55R16 91V 轮胎', skus: [{ spec: '205/55R16 91V' }] },
    profile: structuredClone(DOUYIN_PROFILE_DEFAULTS),
  }), {});
});

test('只有显式 tire 插件才推导轮胎属性与安装尺寸档', () => {
  const plugin = getDouyinCategoryPlugin('tire');
  const attrs = plugin.deriveAttributes({
    product: { title: '防爆轮胎 205/55R16 91V', skus: [{ spec: '205/55R16 91V' }] },
    profile: structuredClone(DOUYIN_PROFILE_DEFAULTS),
  });
  assert.equal(attrs.规格, '205/55R16');
  assert.equal(attrs.轮胎类型, '防爆轮胎');
  assert.deepEqual(plugin.deriveServiceProps({ spec: '205/55R16 91V' }), { rimSizeBucket: '16-17寸' });
});

test('未知插件安全回落到 generic', () => {
  assert.equal(getDouyinCategoryPlugin('food').id, 'generic');
  assert.deepEqual(listDouyinCategoryPlugins(), ['generic', 'tire']);
});
