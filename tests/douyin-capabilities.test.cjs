const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDouyinCapabilities } = require('../dist-electron/electron/platforms/douyin-capabilities.js');
const { DOUYIN_PROFILE_DEFAULTS } = require('../dist-electron/electron/platforms/douyin-profile.js');
const cableSchema = require('./fixtures/douyin-3c-cable.schema.json');

function schema(items = []) {
  return {
    context: {}, global: {}, model: {
      title: {}, pic: {}, spec_detail: {}, sku_detail: {}, freight_id: {},
      category_properties: { items }, privilege_service: {},
    },
  };
}

test('能力矩阵只投影当前店当前叶子 schema', () => {
  const a = buildDouyinCapabilities({
    shopId: 'shop-a', leafId: '100', schema: schema([{ id: 1, label: '品牌', required: true, options: [{ value_id: 8, value_name: '品牌A' }] }]),
    profile: structuredClone(DOUYIN_PROFILE_DEFAULTS),
  });
  const b = buildDouyinCapabilities({
    shopId: 'shop-b', leafId: '200', schema: schema([]),
    profile: structuredClone(DOUYIN_PROFILE_DEFAULTS),
  });
  assert.equal(a.shopId, 'shop-a');
  assert.equal(a.attributes[0].name, '品牌');
  assert.equal(a.installation, 'unknown');
  assert.equal(b.attributes.length, 0);
  assert.ok(b.diagnostics.some((x) => x.includes('能力未知')));
});

test('真实结构脱敏的 3C 数据线 schema 只投影通用能力', () => {
  const out = buildDouyinCapabilities({
    shopId: cableSchema.context.shop_id,
    leafId: cableSchema.context.category_id,
    schema: cableSchema,
    profile: structuredClone(DOUYIN_PROFILE_DEFAULTS),
  });
  assert.equal(out.shopId, 'fixture-shop-3c');
  assert.equal(out.leafId, '1000007177');
  assert.equal(out.nodes.sku_detail, 'supported');
  assert.equal(out.nodes.privilege_service, 'supported');
  assert.equal(out.attributes.filter((x) => x.required).map((x) => x.name).join('、'), '品牌、型号、适用型号、接口类型、生产厂家');
  assert.ok(out.attributes.some((x) => x.name === '长度'));
  assert.equal(out.attributes.some((x) => ['轮网直径', '负荷指数', '速度级别', '轮胎类型'].includes(x.name)), false);
  assert.equal(out.installation, 'unknown');
});

test('已查到店铺模板时安装能力才认 supported', () => {
  const out = buildDouyinCapabilities({
    shopId: 'shop-a', leafId: '100', schema: schema([]),
    profile: structuredClone(DOUYIN_PROFILE_DEFAULTS), installationTemplatesKnown: true,
  });
  assert.equal(out.installation, 'supported');
  assert.equal(out.sku.supported, 'supported');
});
