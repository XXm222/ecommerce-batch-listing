const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { Store } = require('../dist-electron/electron/store.js');
const { ShopService } = require('../dist-electron/electron/shop-service.js');
const { prepareTasks, TaskRunner } = require('../dist-electron/electron/task-runner.js');
const { newProduct, problems } = require('../dist-electron/src/domain.js');
const {
  DouyinApiDraft,
  DOUYIN_PROFILE_DEFAULTS,
} = require('../dist-electron/electron/platforms/douyin-api-draft.js');
const { runSiteSave } = require('../dist-electron/electron/platforms/douyin-site-save.js');
const { DouyinAdapter } = require('../dist-electron/electron/platforms/douyin-adapter.js');

// 抖店真实商品编号为 19 位；保持 mock 与生产响应契约一致。
const pid = '3857071244973310066';
const shop = {
  id: randomUUID(),
  name: 'QA隔离店',
  account: 'qa@example.test',
  platform: 'douyin',
  credentialsSaved: true,
  updatedAt: '2026-11-27',
  douyinShopId: '123456',
  douyinBoundAt: '2026-11-27',
  installTemplate: 'QA安装模板',
};
const context = () => ({
  patches: [],
  guard() {},
  async step(_name, work) {
    return work();
  },
  patch(v) {
    this.patches.push(v);
  },
});
async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'douyin-qa-'));
  const store = await Store.open(directory);
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const product = {
    ...newProduct('QA-001', 'QA可折叠泡脚桶商品标题回归测试专用'),
    category: '家居日用 > 沐浴桶',
    brand: '无品牌',
    reference: '100',
    shipping: '48小时发货及揽收',
    freight: '默认',
    savedAt: '2026-11-27',
    skus: [{ spec: '默认', group: '29.90', single: '39.90', stock: '10' }],
    main: ['主图.png'],
    images: {
      '主图.png': {
        id: 'a'.repeat(64),
        name: '主图.png',
        url: `media://asset/${'a'.repeat(64)}`,
        bytes: 1024,
        width: 600,
        height: 600,
      },
    },
  };
  fs.mkdirSync(path.join(directory, 'assets'));
  fs.writeFileSync(
    path.join(directory, 'assets', 'a'.repeat(64)),
    Buffer.from('89504e470d0a1a0a00000000', 'hex'),
  );
  store.saveShop(shop, 'qa-secret');
  store.saveProducts([product]);
  return { directory, store, product, input: { shopId: shop.id, productIds: [product.id] } };
}

for (const change of ['name', 'account', 'platform'])
  test(`ShopService ${change} 编辑的绑定与安装模板生命周期`, async (t) => {
    const f = await fixture(t);
    const service = new ShopService(
      f.store,
      async () => 'encrypted',
      () => false,
    );
    const saved = await service.save({
      id: shop.id,
      name: change === 'name' ? 'QA新店名' : shop.name,
      account: change === 'account' ? 'other@example.test' : shop.account,
      platform: change === 'platform' ? 'pdd' : 'douyin',
      password: 'test-password',
    });
    for (const key of ['douyinShopId', 'douyinBoundAt', 'installTemplate'])
      assert.equal(saved[key], change === 'name' ? shop[key] : undefined, key);
  });

test('装配冒烟：未绑定拒绝 → 绑定 → douyin_api 快照 → fake adapter succeeded，并清理看门狗', async (t) => {
  const f = await fixture(t);
  f.store.saveShop({ ...shop, douyinShopId: undefined }, 'qa-secret');
  assert.throws(() => prepareTasks(f.store, f.input), /绑定店铺编号/);
  assert.equal(f.store.all('tasks').length, 0);
  f.store.saveShop(shop, 'qa-secret');
  const [id] = prepareTasks(f.store, f.input);
  const task = () => f.store.all('tasks').find((v) => v.id === id);
  assert.equal(task().executionMode, 'douyin_api');
  assert.equal(task().shopSnapshot.douyinShopId, shop.douyinShopId);
  const originalSet = global.setTimeout,
    originalClear = global.clearTimeout;
  const watchdogs = [],
    cleared = [];
  global.setTimeout = (cb, ms, ...args) => {
    const timer = originalSet(cb, ms, ...args);
    if (ms === 600000) watchdogs.push(timer);
    return timer;
  };
  global.clearTimeout = (timer) => {
    cleared.push(timer);
    return originalClear(timer);
  };
  t.after(() => {
    global.setTimeout = originalSet;
    global.clearTimeout = originalClear;
  });
  let called = 0;
  const runner = new TaskRunner(f.store, f.directory, () => ({
    async execute(task, currentShop, ctx) {
      called++;
      assert.equal(currentShop.douyinShopId, shop.douyinShopId);
      ctx.patch({ status: 'succeeded', goodsId: pid });
    },
  }));
  const done = new Promise((resolve) =>
    f.store.onTaskChanged((v) => {
      if (v.id === id && v.completedAt) resolve();
    }),
  );
  runner.start([id]);
  await done;
  await new Promise(setImmediate);
  assert.equal(called, 1);
  assert.equal(task().status, 'succeeded');
  assert.equal(runner.isActive, false);
  assert.equal(watchdogs.length, 1);
  assert.ok(cleared.includes(watchdogs[0]));
  assert.equal(watchdogs[0].hasRef(), false);
});

test('换绑后 preflight 停止，不调用适配器', async (t) => {
  const f = await fixture(t);
  const [id] = prepareTasks(f.store, f.input);
  f.store.saveShop({ ...shop, douyinShopId: '654321' }, 'qa-secret');
  let calls = 0;
  const runner = new TaskRunner(f.store, f.directory, () => ({
    async execute() {
      calls++;
    },
  }));
  const done = new Promise((resolve) =>
    f.store.onTaskChanged((v) => {
      if (v.completedAt) resolve();
    }),
  );
  runner.start([id]);
  await done;
  await new Promise(setImmediate);
  const result = f.store.all('tasks')[0];
  assert.equal(calls, 0);
  assert.equal(result.status, 'awaiting_user');
  assert.equal(result.error.code, 'shop_changed');
});

test('旧抖店任务没有店铺编号快照时不能自动认领当前店', async (t) => {
  const f = await fixture(t);
  const [id] = prepareTasks(f.store, f.input);
  const task = f.store.all('tasks').find((v) => v.id === id);
  delete task.shopSnapshot.douyinShopId;
  f.store.updateTask(task);
  let calls = 0;
  const runner = new TaskRunner(f.store, f.directory, () => ({
    async execute() {
      calls++;
    },
  }));
  const done = new Promise((resolve) =>
    f.store.onTaskChanged((v) => {
      if (v.completedAt) resolve();
    }),
  );
  runner.start([id]);
  await done;
  await new Promise(setImmediate);
  const result = f.store.all('tasks')[0];
  assert.equal(calls, 0);
  assert.equal(result.status, 'awaiting_user');
  assert.equal(result.error.code, 'shop_changed');
  assert.match(result.error.message, /没有记录目标店铺编号/);
});

test('抖店任务缺少 douyin_api 模式时直接拒绝，不打开浏览器', async (t) => {
  const f = await fixture(t);
  const adapter = new DouyinAdapter(f.directory, async () => 'qa-password');
  await assert.rejects(
    adapter.execute({ executionMode: 'pdd_api' }, shop, context()),
    /douyin_api/,
  );
});

test('看门狗超时后旧执行晚到的 patch 不覆盖终态', async (t) => {
  const f = await fixture(t);
  const [id] = prepareTasks(f.store, f.input);
  const originalSet = global.setTimeout;
  const originalClear = global.clearTimeout;
  let watchdog;
  global.setTimeout = (cb, ms, ...args) => {
    if (ms === 600000) {
      watchdog = cb;
      return { __qaWatchdog: true, hasRef: () => false, unref() {} };
    }
    return originalSet(cb, ms, ...args);
  };
  global.clearTimeout = (timer) => {
    if (timer && timer.__qaWatchdog) return;
    return originalClear(timer);
  };
  t.after(() => {
    global.setTimeout = originalSet;
    global.clearTimeout = originalClear;
  });
  let late;
  const runner = new TaskRunner(f.store, f.directory, () => ({
    async execute(_task, _shop, context) {
      late = context;
      return new Promise(() => {});
    },
  }));
  const done = new Promise((resolve) =>
    f.store.onTaskChanged((v) => {
      if (v.completedAt) resolve();
    }),
  );
  runner.start([id]);
  await new Promise(setImmediate);
  assert.ok(watchdog, '应捕获 10 分钟看门狗');
  watchdog();
  await done;
  const result = f.store.all('tasks')[0];
  assert.equal(result.status, 'awaiting_user');
  assert.equal(result.error.code, 'platform_changed');
  late.patch({ status: 'succeeded' }, 'late success');
  assert.equal(f.store.all('tasks')[0].status, 'awaiting_user');
  assert.throws(() => late.guard(), /超时中止/);
});

for (const variant of ['valid', 'empty-id', 'no-categories', 'schema-failed'])
  test(`probeShopId fake bridge: ${variant}`, async (t) => {
    const f = await fixture(t);
    const routes = [];
    const api = new DouyinApiDraft(
      {
        async eval(script) {
          const match = script.match(/\)\((\{"route"[\s\S]*)\)$/);
          assert.ok(match, '必须发送实际页面 API 脚本');
          const input = JSON.parse(match[1]);
          routes.push(input.route);
          if (input.route.includes('getSchema'))
            return {
              ok: true,
              value:
                variant === 'schema-failed'
                  ? { code: 500 }
                  : {
                      data: {
                        context: { shop_id: variant === 'empty-id' ? '' : '123456' },
                        model: {},
                      },
                    },
            };
          return {
            ok: true,
            value: {
              data:
                variant === 'no-categories'
                  ? []
                  : [{ id: 99, name: 'QA叶子', enable: 1, is_leaf: true }],
            },
          };
        },
      },
      f.directory,
      async () => {},
    );
    if (variant === 'valid') {
      assert.equal(await api.probeShopId(shop), '123456');
      assert.equal(routes.length, 2);
    } else
      await assert.rejects(
        api.probeShopId(shop),
        variant === 'empty-id'
          ? /shop_id/
          : variant === 'no-categories'
            ? /可用类目/
            : /model\/context/,
      );
  });

function readbackApi(directory, detail, listing) {
  const calls = [];
  const api = new DouyinApiDraft(
    {
      async eval(script) {
        const input = JSON.parse(script.match(/\)\((\{"route"[\s\S]*)\)$/)[1]);
        calls.push(input.route);
        if (input.route.includes('previewDetail'))
          return { ok: true, value: { code: 0, data: detail } };
        return { ok: true, value: listing(input.route) };
      },
    },
    directory,
    async () => {},
  );
  return { api, calls };
}
const goodDetail = {
  name: 'QA可折叠泡脚桶商品标题回归测试专用',
  status: 0,
  sku_detail: [{}],
  pic: [{}],
  market_price: 39.9,
};
for (const [label, overrides, message] of [
  ['empty-title', { name: '' }, /没有标题/],
  ['non-draft', { status: 1 }, /不是草稿状态/],
  ['sku-count', { sku_detail: [] }, /SKU 行数/],
  ['pic-count', { pic: [] }, /主图数量/],
  ['list-missing', {}, /前五页没有找到/],
])
  test(`readback rejects ${label}`, async (t) => {
    const f = await fixture(t);
    const { api } = readbackApi(f.directory, { ...goodDetail, ...overrides }, () => ({
      data: {},
      total: 0,
    }));
    await assert.rejects(
      api.readback({ goodsId: pid, productSnapshot: f.product }, shop, context()),
      message,
    );
  });

test('readback 第二页按 PID 确认后成功', async (t) => {
  const f = await fixture(t);
  let page = 0;
  const { api, calls } = readbackApi(f.directory, goodDetail, () => ({
    total: 101,
    data:
      page++ === 0
        ? Object.fromEntries(
            Array.from({ length: 100 }, (_, i) => [i, { product_id: `other-${i}`, status: 0 }]),
          )
        : { 0: { product_id: pid, status: 0, draft_status: 1 } },
  }));
  const ctx = context();
  await api.readback({ goodsId: pid, productSnapshot: f.product }, shop, ctx);
  assert.equal(page, 2);
  assert.match(calls[2], /page=1/);
  assert.equal(ctx.patches.at(-1).goodsId, pid);
});

test('readback 详情图按签名参数与站点补图放行', async (t) => {
  const f = await fixture(t);
  const product = {
    ...f.product,
    main: ['https://example.test/main-1.png'],
    detail: ['https://example.test/detail-1.png'],
  };
  const detail = {
    ...goodDetail,
    pic: [{ url: 'https://example.test/main-1.png?x-expires=1&x-signature=aa' }],
    description:
      '<p><img src="https://example.test/detail-1.png?x-expires=1&x-signature=bb"></p>' +
      '<p><img src="https://example.test/site-placeholder.png"></p>',
  };
  const { api } = readbackApi(f.directory, detail, () => ({
    total: 1,
    data: { 0: { product_id: pid, status: 0, draft_status: 1 } },
  }));
  await api.readback({ goodsId: pid, productSnapshot: product }, shop, context());
});

test('readback 详情图缺了提交的图仍判不一致', async (t) => {
  const f = await fixture(t);
  const product = {
    ...f.product,
    main: ['https://example.test/main-1.png'],
    detail: ['https://example.test/detail-1.png'],
  };
  const detail = {
    ...goodDetail,
    pic: [{ url: 'https://example.test/main-1.png' }],
    description: '<img src="https://example.test/other.png">',
  };
  const { api } = readbackApi(f.directory, detail, () => ({
    total: 1,
    data: { 0: { product_id: pid, status: 0, draft_status: 1 } },
  }));
  await assert.rejects(
    api.readback({ goodsId: pid, productSnapshot: product }, shop, context()),
    /description 读回与提交基准不一致/,
  );
});

function siteBridge(options = {}) {
  let saves = 0;
  return {
    async navigate() {},
    async upload() {},
    async wait(work, _ms, message) {
      if (!(await work())) throw new Error(message);
    },
    async eval(script) {
      if (script.includes("via: 'node'")) return { ok: true, via: 'node' };
      if (script.includes('disableCategory')) return { usable: true, state: 'selected' };
      if (script.includes('const hit = [], miss = []') && script.includes("'title'"))
        return { ok: true, hit: ['title', 'pic'], miss: options.missing ? [options.missing] : [] };
      if (script.includes('ids: remapped.map'))
        return options.skuFail
          ? { ok: false, err: 'QA-write-failed' }
          : { ok: true, ids: ['seed'] };
      if (script.includes('dy-detail-input')) return { ok: false, reason: 'no-button' };
      if (script.includes('const cap = []')) {
        saves++;
        if (options.retry && saves === 1) return { ok: false, msg: 'spec_detail_id' };
        // 执行真实保存脚本，而不是伪造它的 PID 选择结果。
        const publishStore = {
          schemaForm: { children: {} },
          async saveGoods() {
            const x = new sandbox.XMLHttpRequest();
            x.open('POST', '/addWithSchema');
            x.send(JSON.stringify({ code: 0, data: { product_id: pid } }));
            const y = new sandbox.XMLHttpRequest();
            y.open('POST', '/checkWithSchema');
            y.send(JSON.stringify({ code: 0, data: {} }));
          },
        };
        class XHR {
          open(_m, u) {
            this.url = u;
          }
          addEventListener(_event, cb) {
            this.cb = cb;
          }
          send(body) {
            this.status = 200;
            this.responseText = body;
            this.cb();
          }
        }
        const sandbox = {
          document: {
            getElementById: () => ({ __reactFiber$qa: { memoizedProps: { publishStore } } }),
          },
          window: { fetch() {} },
          XMLHttpRequest: XHR,
          setTimeout,
        };
        return vm.runInNewContext(script, sandbox);
      }
      return true;
    },
  };
}
function siteInput(options = {}) {
  return {
    bridge: siteBridge(options),
    profile: structuredClone(DOUYIN_PROFILE_DEFAULTS),
    seedImagePath: 'qa-seed.png',
    model: {
      title: { value: goodDetail.name },
      spec_detail: { value: [] },
      sku_detail: { value: [{}] },
    },
    imageUrls: ['qa-image'],
    properties: {},
  };
}
for (const missing of ['title', 'pic'])
  test(`site 注入缺 ${missing} 时不落保存意图`, async () => {
    let before = 0;
    const input = siteInput({ missing });
    input.beforeSave = () => before++;
    await assert.rejects(runSiteSave(input), /关键节点没有写进去/);
    assert.equal(before, 0);
  });
test('site SKU 写入失败不能保存', async () => {
  let before = 0;
  const input = siteInput({ skuFail: true });
  input.beforeSave = () => before++;
  await assert.rejects(runSiteSave(input), /SKU 节点写入失败/);
  assert.equal(before, 0);
});
test('site 详情控件缺失不能保存', async () => {
  const input = siteInput();
  input.profile.site.detail.enabled = true;
  input.detailFiles = ['qa-detail.png'];
  await assert.rejects(runSiteSave(input), /找不到商详图片上传控件/);
});
test('site SKU 重试只落一次意图，真实响应脚本优先选择带 PID 的响应', async () => {
  let before = 0;
  const input = siteInput({ retry: true });
  input.beforeSave = () => before++;
  const saved = await runSiteSave(input);
  assert.equal(before, 1);
  assert.equal(saved.productId, pid);
  assert.equal(saved.url, '/addWithSchema');
});

test('site 保存重试前会再次复核店铺，复核失败不再保存', async () => {
  const input = siteInput({ retry: true });
  let checks = 0;
  input.beforeEachSave = () => {
    checks += 1;
    if (checks === 2) throw new Error('shop switched between retries');
  };
  await assert.rejects(runSiteSave(input), /shop switched between retries/);
  assert.equal(checks, 2);
});

test('REGRESSION: 普通 Store 素材必须能供抖店 uploadImages 使用', async (t) => {
  const f = await fixture(t);
  let uploaded = 0;
  const api = new DouyinApiDraft(
    {
      async eval() {
        uploaded++;
        return { ok: true, urls: ['qa-uploaded', 'qa-uploaded', 'qa-uploaded'] };
      },
    },
    f.directory,
    async () => {},
  );
  assert.deepEqual(
    await api.uploadImages(
      { ...f.product, main: ['主图.png', '主图.png', '主图.png'] },
      context(),
      shop,
    ),
    ['qa-uploaded', 'qa-uploaded', 'qa-uploaded'],
  );
  assert.equal(uploaded, 1);
});

test('REGRESSION: buildBody 不应把详情图复制进主图槽位', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const p = { ...f.product, main: ['main1', 'main2', 'main3'], detail: ['detail1'] };
  const body = api.buildBody({
    product: p,
    leaf: '99',
    categoryPath: ['QA类目'],
    schema: { context: { shop_id: shop.douyinShopId }, model: {}, global: {} },
    imageUrls: ['main1', 'main2', 'main3', 'detail1'],
  });
  assert.deepEqual(
    body.schema.model.pic.value.map((item) => item.url),
    ['main1', 'main2', 'main3'],
  );
});

test('REGRESSION: 混合本地与远程图上传必须保持主图/详情图的顺序', async (t) => {
  const f = await fixture(t);
  const local = path.join(f.directory, 'seed.png');
  fs.writeFileSync(local, Buffer.from('89504e470d0a1a0a00000000', 'hex'));
  const p = {
    main: [local, 'https://example.test/main2.png', 'https://example.test/main3.png'],
    detail: ['https://example.test/detail.png'],
    images: {},
  };
  const api = new DouyinApiDraft(
    {
      async eval() {
        return { ok: true, urls: ['https://example.test/main.png'] };
      },
    },
    f.directory,
    async () => {},
  );
  assert.deepEqual(await api.uploadImages(p, context(), shop), [
    'https://example.test/main.png',
    'https://example.test/main2.png',
    'https://example.test/main3.png',
    'https://example.test/detail.png',
  ]);
});

test('buildBody 用 SKU 的商品编码而不是长规格值作为 spec_model_code', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const p = {
    ...f.product,
    main: ['main1', 'main2', 'main3'],
    detail: [],
    skus: [
      {
        spec: '【豪华旗舰型】敏锐操控 节油耐用 舒心驾驭',
        single: '419',
        stock: '77',
        code: 'QA-001',
      },
    ],
  };
  const body = api.buildBody({
    product: p,
    leaf: '99',
    categoryPath: ['QA类目'],
    schema: { context: { shop_id: shop.douyinShopId }, model: {}, global: {} },
    imageUrls: ['main1', 'main2', 'main3'],
  });
  assert.equal(body.schema.model.sku_detail.value[0].spec_model_code, 'QA-001');
});

test('buildBody 拒绝超长或含反斜杠的商品编码', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  for (const code of ['x'.repeat(31), 'QA\\001', 'QA\t001']) {
    const p = {
      ...f.product,
      main: ['main1', 'main2', 'main3'],
      detail: [],
      skus: [{ spec: '225/55R18', single: '419', stock: '77', code }],
    };
    assert.throws(
      () =>
        api.buildBody({
          product: p,
          leaf: '99',
          categoryPath: ['QA类目'],
          schema: { context: { shop_id: shop.douyinShopId }, model: {}, global: {} },
          imageUrls: ['main1', 'main2', 'main3'],
        }),
      /商品编码/,
    );
  }
});

test('抖店把品牌作为类目属性时，problems 不按拼多多保留字段误报', async (t) => {
  const f = await fixture(t);
  const withBrand = {
    ...f.product,
    attributes: [{ name: '品牌', value: 'Dunlop/邓禄普', required: true }],
  };
  assert.ok(problems(withBrand).some((line) => line.includes('品牌')));
  assert.deepEqual(problems(withBrand, 'douyin'), []);
});

test('buildBody direct 模式也写 sale 的发货/库存/上下架设置', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const p = {
    ...f.product,
    main: ['main1', 'main2', 'main3'],
    detail: [],
    sale: {
      presell_type: '0',
      delivery_delay_day: '2',
      reduce_type: '2',
      max_buy_num: '3',
      start_sale_type: '1',
      reference_price_enable: 'true',
      freight_id: '1087657858',
    },
    skus: [{ spec: '225/55R18', single: '419', stock: '77', code: '' }],
  };
  const body = api.buildBody({
    product: p,
    leaf: '99',
    categoryPath: ['QA类目'],
    schema: { context: { shop_id: shop.douyinShopId }, model: {}, global: {} },
    imageUrls: ['main1', 'main2', 'main3'],
  });
  const m = body.schema.model;
  assert.equal(m.presell_type.value, '0');
  assert.equal(m.delivery_delay_day.value, '2');
  assert.equal(m.reduce_type.value, '2');
  assert.equal(m.max_buy_num.value, '3');
  assert.equal(m.start_sale_type.value, '1');
  assert.equal(m.reference_price_enable.value, 'true');
  assert.equal(m.freight_id.value, '1087657858');
});

const brandSchema = (options) => ({
  context: { shop_id: shop.douyinShopId },
  model: {
    category_properties: {
      items: [{ property_id: 1687, property_name: '品牌', options }],
    },
  },
  global: {},
});

test('buildBody 把品牌写进类目属性（要 value_id，不是只写名字）', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const body = api.buildBody({
    product: { ...f.product, brand: 'Dunlop/邓禄普', main: ['main1', 'main2', 'main3'], detail: [] },
    leaf: '99',
    categoryPath: ['QA类目'],
    schema: brandSchema([{ value_id: 400565334, value_name: 'Dunlop/邓禄普' }]),
    imageUrls: ['main1', 'main2', 'main3'],
  });
  assert.deepEqual(body.schema.model.category_properties.value['1687'], [
    { value_id: '400565334', value_name: 'Dunlop/邓禄普' },
  ]);
});

test('buildBody 品牌只有品牌名一侧也能对上候选', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const body = api.buildBody({
    product: { ...f.product, brand: '邓禄普', main: ['main1', 'main2', 'main3'], detail: [] },
    leaf: '99',
    categoryPath: ['QA类目'],
    schema: brandSchema([{ value_id: 400565334, value_name: 'Dunlop/邓禄普' }]),
    imageUrls: ['main1', 'main2', 'main3'],
  });
  assert.equal(body.schema.model.category_properties.value['1687'][0].value_id, '400565334');
});

test('buildBody 品牌不在授权候选里就报错并列出候选', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  assert.throws(
    () =>
      api.buildBody({
        product: { ...f.product, brand: '某不存在品牌', main: ['main1', 'main2', 'main3'], detail: [] },
        leaf: '99',
        categoryPath: ['QA类目'],
        schema: brandSchema([
          { value_id: 1, value_name: '品牌A' },
          { value_id: 2, value_name: '品牌B' },
        ]),
        imageUrls: ['main1', 'main2', 'main3'],
      }),
    /不在该类目的授权品牌里/,
  );
});

test('品牌命中多个授权候选时拒绝猜选', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  assert.throws(
    () =>
      api.buildProperties(
        brandSchema([
          { value_id: 1, value_name: 'Dunlop/邓禄普' },
          { value_id: 2, value_name: 'Dunlop/邓禄普' },
        ]),
        {},
        undefined,
        'Dunlop/邓禄普',
      ),
    /匹配到多个授权候选/,
  );
});

test('真实 3C 数据线 schema 没有品牌候选时在任何上传前被阻断', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const schema = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures', 'douyin-3c-cable.schema.json'), 'utf8'),
  );
  assert.throws(
    () => api.buildProperties(schema, {}, undefined, '任意品牌'),
    /当前 schema 未返回有效候选/,
  );
});

test('真实 3C 数据线 schema 的必填品牌为空时在上传前被阻断', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const schema = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures', 'douyin-3c-cable.schema.json'), 'utf8'),
  );
  for (const emptyBrand of ['', '   ']) {
    assert.throws(
      () => api.buildProperties(schema, {}, undefined, emptyBrand),
      /要求填写商品品牌/,
    );
  }
});

test('非必填品牌为空时不会被品牌预检误挡', async (t) => {
  const f = await fixture(t);
  const api = new DouyinApiDraft({}, f.directory, async () => {});
  const schema = brandSchema([]);
  schema.model.category_properties.items[0].required = false;
  assert.deepEqual(api.buildProperties(schema, {}, undefined, ''), {});
});

// execute() 级回归：品牌解析必须在 uploadImages 之前失败。
// 假 bridge 只统计真正带 files 的上传脚本，因此「品牌非法 → 上传 0 次」可直接证明预检生效；
// 反过来说，删掉预检这一行，下面三条用例的上传次数会变成 1（末尾合法品牌用例即对照组）。
function executeBrandApi(directory, brandOptions, required = true) {
  let uploads = 0;
  const routes = [];
  const api = new DouyinApiDraft(
    {
      async eval(script) {
        if (script.includes('"files"')) {
          uploads++;
          return { ok: true, urls: ['https://example.test/qa-upload.png'] };
        }
        const input = JSON.parse(script.match(/\)\((\{"route"[\s\S]*)\)$/)[1]);
        routes.push(input.route);
        if (input.route.includes('getSchema'))
          return {
            ok: true,
            value: {
              data: {
                context: { shop_id: '123456' },
                model: {
                  category_properties: {
                    items: [
                      { property_id: 1687, property_name: '品牌', required, options: brandOptions },
                    ],
                  },
                },
              },
            },
          };
        const cid = new URL('http://qa' + input.route).searchParams.get('cid');
        const data =
          cid === '0'
            ? [{ id: 10, name: '家居日用', enable: 1, is_leaf: false }]
            : cid === '10'
              ? [{ id: 20, name: '沐浴桶', enable: 1, is_leaf: true }]
              : [];
        return { ok: true, value: { data } };
      },
    },
    directory,
    async () => {},
  );
  return { api, routes, uploads: () => uploads };
}

async function brandExecuteCase(t, brand, brandOptions, required = true) {
  const f = await fixture(t);
  f.store.saveProducts([{ ...f.product, brand }]);
  const [id] = prepareTasks(f.store, f.input);
  const task = f.store.all('tasks').find((v) => v.id === id);
  return { ...executeBrandApi(f.directory, brandOptions, required), task };
}

for (const [label, brand, options, message] of [
  ['空品牌', '', [], /要求填写商品品牌/],
  ['空候选', '任意品牌', [], /当前 schema 未返回有效候选/],
  [
    '多候选',
    'Dunlop/邓禄普',
    [
      { value_id: 1, value_name: 'Dunlop/邓禄普' },
      { value_id: 2, value_name: 'Dunlop/邓禄普' },
    ],
    /匹配到多个授权候选/,
  ],
])
  test(`execute 品牌预检失败（${label}）时上传次数为 0`, async (t) => {
    const { api, task, uploads } = await brandExecuteCase(t, brand, options);
    await assert.rejects(api.execute(task, shop, context()), message);
    assert.equal(uploads(), 0);
  });

test('execute 品牌合法时会进入上传，证明 0 次来自预检而不是流程没走到上传', async (t) => {
  const { api, task, uploads } = await brandExecuteCase(t, 'Dunlop/邓禄普', [
    { value_id: 400565334, value_name: 'Dunlop/邓禄普' },
  ]);
  // 后续组包依赖完整 schema，这里只要求「已经发生上传」；失败点必须在预检之后。
  await assert.rejects(api.execute(task, shop, context()));
  assert.equal(uploads(), 1);
});
