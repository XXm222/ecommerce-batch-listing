const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

// Load current sources in memory: never build or share dist-electron with other runs.
const cache = new Map();
function loadSource(filename) {
  filename = path.resolve(filename);
  if (cache.has(filename)) return cache.get(filename).exports;
  const mod = new Module(filename, module);
  cache.set(filename, mod);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = mod.require.bind(mod);
  mod.require = (id) => {
    const candidate = id.startsWith('.') ? path.resolve(path.dirname(filename), id) + '.ts' : '';
    return candidate && fs.existsSync(candidate) ? loadSource(candidate) : originalRequire(id);
  };
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  mod._compile(source, filename);
  return mod.exports;
}
const { DouyinApiDraft, DOUYIN_PROFILE_DEFAULTS } = loadSource(
  path.join(__dirname, '../electron/platforms/douyin-api-draft.ts'),
);
const pid = '1234567890123456';
const shop = { id: 'readback-test', name: '测试店', account: 'test', platform: 'douyin' };
const product = () => ({
  title: '完整商品标题轮胎规格回归测试',
  skus: [
    { spec: 'A', single: '12.30', group: '9.90', stock: '10' },
    { spec: 'B', single: '23.40', group: '19.90', stock: '20' },
  ],
  main: ['https://example.test/a.png', 'https://example.test/b.png'],
  detail: ['https://example.test/detail.png'],
  images: {},
  sale: { freight_id: '123456', delivery_delay_day: '1' },
  fields: { max_buy_num: 3 },
  services: { storeInstallation: { templateId: '987654321' } },
});
const model = () => ({
  goods_category: { value: { category_leaf_id: 99 } },
  sku_detail: {
    value: [
      {
        spec_model_code: 'A',
        price: '12.300',
        stock_info: { stock_num: 10 },
        spec_detail_ids: ['a'],
      },
      {
        spec_model_code: 'B',
        price: '23.4',
        stock_info: { stock_num: 20 },
        spec_detail_ids: ['b'],
      },
    ],
  },
  spec_detail: {
    value: [
      {
        name: '型号',
        spec_values: [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
        ],
      },
    ],
  },
  pic: { value: product().main.map((url) => ({ url })) },
  description: { value: '<p><img src="https://example.test/detail.png"></p>' },
  freight_id: { value: '123456' },
  privilege_service: {
    value: { 'privilege#store_installation': { selected: true, option_id: '987654321' } },
  },
  delivery_delay_day: { value: 1 },
  max_buy_num: { value: '3' },
});
function fixture(options = {}) {
  const cfg = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  cfg.readback.requireDeepFields = options.required || [];
  Object.assign(cfg.title, options.title || {});
  const routes = [];
  const api = new DouyinApiDraft(
    {
      async eval(script) {
        const input = JSON.parse(script.match(/\)\((\{"route"[\s\S]*)\)$/)[1]);
        routes.push(input.route);
        if (input.route.includes('previewDetail'))
          return {
            ok: true,
            value: { code: 0, data: { name: product().title, status: 0, ...options.detail } },
          };
        if (input.route.includes('getSchema')) {
          assert.match(input.route, /product_id=1234567890123456/);
          if (options.schemaError) return { ok: false, text: 'unavailable' };
          return {
            ok: true,
            value: {
              code: 0,
              data: {
                context: { product_id: options.schemaId || pid },
                model: options.model || {},
              },
            },
          };
        }
        return {
          ok: true,
          value: { data: { 0: { product_id: pid, status: 0, draft_status: 1 } }, total: 1 },
        };
      },
    },
    path.join(__dirname, '__no_profile__'),
    async () => {},
  );
  // profile() 现在按 shopId 缓存：键 '' 表示"当前店铺配置"，这样注入测试配置仍然生效。
  const cachedProfile = { profile: cfg, sources: ['test'] };
  api.profileCache = new Map([
    ['', cachedProfile],
    [String(shop?.id || ''), cachedProfile],
  ]);
  const ctx = {
    patches: [],
    guard() {},
    async step(_key, work) {
      return work();
    },
    patch(v) {
      this.patches.push(v);
    },
  };
  const task = {
    goodsId: pid,
    apiDraft: { categoryId: 99 },
    productSnapshot: options.product || product(),
  };
  return {
    api,
    ctx,
    routes,
    task,
    run: () => api.readback(task, shop, ctx),
    checks: () => ctx.patches.find((v) => v.backendChecks)?.backendChecks || [],
  };
}
for (const field of ['price', 'stock', 'spec'])
  test(`同 SKU 数量但 ${field} 不同必须失败`, async () => {
    const m = model();
    if (field === 'price') m.sku_detail.value[0].price = '12.31';
    if (field === 'stock') m.sku_detail.value[0].stock_info.stock_num = 9;
    if (field === 'spec') m.sku_detail.value[0].spec_detail_ids = ['b'];
    const f = fixture({ model: m });
    await assert.rejects(f.run(), /SKU 行数\/价格\/库存\/规格/);
    assert.equal(f.checks().find((c) => c.key === 'sku_detail').status, 'failed');
  });
for (const kind of ['url', 'order', 'detail'])
  test(`图片数量相同但 ${kind} 不同必须失败`, async () => {
    const m = model();
    if (kind === 'url') m.pic.value[0].url = 'https://example.test/wrong.png';
    if (kind === 'order') m.pic.value.reverse();
    if (kind === 'detail') m.description.value = '<img src="https://example.test/wrong.png">';
    await assert.rejects(
      fixture({ model: m }).run(),
      kind === 'detail' ? /description/ : /主图数量\/URL\/顺序/,
    );
  });
for (const field of [
  'goods_category',
  'freight_id',
  'privilege_service',
  'delivery_delay_day',
  'max_buy_num',
])
  test(`${field} 不同必须失败`, async () => {
    const m = model();
    m[field].value = field === 'goods_category' ? { category_leaf_id: 100 } : 'wrong';
    await assert.rejects(fixture({ model: m }).run(), /不一致/);
  });
test('缺字段默认可确认存在，但深核证据不能 passed', async () => {
  const f = fixture();
  await f.run();
  for (const key of [
    'sku_detail',
    'pic',
    'description',
    'category_leaf_id',
    'freight_id',
    'privilege_service',
  ])
    assert.equal(f.checks().find((c) => c.key === key).status, 'not_checked', key);
});
for (const key of ['sku_detail', 'skus', 'pic', 'description', 'freight_id', 'typo'])
  test(`requireDeepFields=${key} 缺字段即失败`, async () => {
    await assert.rejects(fixture({ required: [key] }).run(), /必核字段缺少完整证据/);
  });
test('SKU 按业务键匹配，字符串/分价格和库存归一化', async () => {
  const m = model();
  m.sku_detail.value.reverse();
  delete m.sku_detail.value[0].price;
  m.sku_detail.value[0].price_cent = '2340';
  m.sku_detail.value[0].stock_info.stock_num = '20';
  const f = fixture({
    model: m,
    required: [
      'sku_detail',
      'pic',
      'description',
      'goods_category',
      'freight_id',
      'privilege_service',
    ],
  });
  await f.run();
  assert.equal(f.checks().find((c) => c.key === 'sku_detail').status, 'passed');
});
test('标题站点前后缀与全半角空白归一化', async () => {
  const f = fixture({
    detail: {
      name: '【站点】 完整 商品标题轮胎规格回归测试 官方',
      title_prefix: '【站点】',
      title_suffix: '官方',
    },
  });
  await f.run();
  assert.equal(f.checks().find((c) => c.key === 'title').status, 'passed');
});
test('相同标题前 N 字但尾部不同仍失败，空标题失败', async () => {
  await assert.rejects(fixture({ detail: { name: product().title + '错误' } }).run(), /完整标题/);
  await assert.rejects(fixture({ detail: { name: '' } }).run(), /没有标题/);
});
test('previewDetail 返回的深字段不能被正确 schema 掩盖', async () => {
  await assert.rejects(
    fixture({ model: model(), detail: { freight_id: 'wrong' } }).run(),
    /freight_id/,
  );
});
test('schema 不可用或返回其他商品时，必核字段不得通过', async () => {
  for (const options of [{ schemaError: true }, { schemaId: 'another-product', model: model() }])
    await assert.rejects(fixture({ ...options, required: ['sku_detail'] }).run(), /缺少完整证据/);
});
test('本地图片没有上传 URL 基准时不能用张数冒充验证通过', async () => {
  const p = product();
  p.main = ['local-a.png', 'local-b.png'];
  const f = fixture({ model: model(), product: p });
  await f.run();
  assert.equal(f.checks().find((c) => c.key === 'pic').status, 'not_checked');
  await assert.rejects(
    fixture({ model: model(), product: p, required: ['pic'] }).run(),
    /缺少完整证据/,
  );
});
test('goods_srv_templates 提供提交基准时严格核对', async () => {
  const p = product();
  p.fields.goods_srv_templates = [{ template_id: '123' }];
  const m = model();
  m.goods_srv_templates = { value: [{ template_id: '456' }] };
  await assert.rejects(fixture({ model: m, product: p }).run(), /goods_srv_templates/);
});
test('规格 ID 无法解析时不能声称组合核对通过', async () => {
  const m = model();
  delete m.spec_detail;
  const f = fixture({ model: m });
  await f.run();
  assert.equal(f.checks().find((c) => c.key === 'sku_detail').status, 'not_checked');
});
test('只返回 SKU 数量不等于 SKU 深核通过', async () => {
  const f = fixture({ detail: { sku_detail: [{}, {}] } });
  await f.run();
  assert.equal(f.checks().find((c) => c.key === 'sku_detail').status, 'not_checked');
});
