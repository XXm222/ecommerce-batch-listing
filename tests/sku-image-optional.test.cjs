const test = require('node:test');
const assert = require('node:assert/strict');

const { missingSkuImages, TAOBAO_TEMPLATE_FORMAT } = require('../dist-electron/src/domain.js');

const product = (over = {}) => ({
  id: 'p',
  code: 'DL-1',
  title: '玲珑轮胎 195/65R15',
  category: '整车及配件 > 汽车零配件 > 轮胎',
  brand: '玲珑',
  material: '',
  audience: '',
  foldable: '',
  reference: '',
  skuCode: '',
  discount: '',
  shipping: '',
  freight: '',
  expectedShop: '玲珑轮胎官方旗舰店',
  demo: false,
  source: '',
  templateFormat: '运营模板 v3',
  main: [],
  detail: [],
  images: {},
  skus: [
    { spec: '默认', group: '199', single: '209', stock: '10', options: [{ name: '尺寸', value: '15寸' }] },
    { spec: '大号', group: '299', single: '309', stock: '5', options: [{ name: '尺寸', value: '17寸' }] },
  ],
  ...over,
});

test('抖店不要求规格图：缺图不算待补', () => {
  assert.deepEqual(missingSkuImages(product(), 'douyin'), []);
  assert.deepEqual(missingSkuImages(product({ templateFormat: '逐项填写' }), 'douyin'), []);
});

test('拼多多仍会提示缺规格图', () => {
  assert.deepEqual(missingSkuImages(product(), 'pdd'), [0, 1]);
  assert.deepEqual(missingSkuImages(product(), undefined), [0, 1]);
});

test('淘宝本来就跳过规格图', () => {
  assert.deepEqual(missingSkuImages(product({ templateFormat: TAOBAO_TEMPLATE_FORMAT }), 'pdd'), []);
  assert.deepEqual(missingSkuImages(product({ templateFormat: TAOBAO_TEMPLATE_FORMAT })), []);
});

test('拼多多有规格图就不提示，图片名没对上才提示', () => {
  const withImage = product({
    images: { 'sku-1.jpg': { id: 'a1', name: 'sku-1.jpg', url: 'file://a1' } },
    skus: [
      { spec: '默认', group: '199', single: '209', stock: '10', options: [{ name: '尺寸', value: '15寸' }], image: 'sku-1.jpg' },
      { spec: '大号', group: '299', single: '309', stock: '5', options: [{ name: '尺寸', value: '17寸' }], image: 'gone.jpg' },
    ],
  });
  assert.deepEqual(missingSkuImages(withImage, 'pdd'), [1]);
});

test('没有任何规格选项的默认 SKU 不提示', () => {
  const plain = product({ skus: [{ spec: '默认规格', group: '199', single: '209', stock: '10' }] });
  assert.deepEqual(missingSkuImages(plain, 'pdd'), []);
  assert.deepEqual(missingSkuImages(plain, 'douyin'), []);
});
