/**
 * 抖店「保存不确定」恢复矩阵。
 *
 * 全部用假 bridge + 假网络响应，覆盖：
 *  1. 保存请求超时 → 落 save_uncertain，不重试提交；
 *  2. 返回成功但没有 product_id → 不重建、转读回；
 *  3. 读回延迟（首次无结果、后续有结果）→ 最终成功且只提交一次；
 *  4. 应用重启恢回（已有 saveAttemptedAt + product_id）→ 只读回，不调 addWithSchema；
 *  5. 执行中店铺身份变化 → preflight 拦停，不调用保存。
 *
 * 每条用例都断言「提交次数」（addWithSchema / editWithSchema 的 POST 计数），
 * 用计数器证明没有第二次提交。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DouyinApiDraft,
  DOUYIN_PROFILE_DEFAULTS,
} = require('../dist-electron/electron/platforms/douyin-api-draft.js');
const { ExecutionError, classifyError } = require('../dist-electron/electron/execution.js');

const SHOP_ID = '123456';
const PID = '3857071244973310066';
const TITLE = '抖音保存恢复测试商品标题至少十五个字符';
const LEAF_CID = '2';

const shop = {
  id: 'shop-save-recovery',
  name: '恢复测试店铺',
  account: 'qa@example.test',
  platform: 'douyin',
  credentialsSaved: true,
  updatedAt: '2026-11-30',
  douyinShopId: SHOP_ID,
  douyinBoundAt: '2026-11-30',
};

/** direct 模式 + 关掉签名（签名是页面运行时的事，这里只测保存/读回时序） */
function profile() {
  const cfg = JSON.parse(JSON.stringify(DOUYIN_PROFILE_DEFAULTS));
  cfg.save.mode = 'direct';
  cfg.meta.signature.enabled = false;
  cfg.meta.signature.required = false;
  cfg.category.pinnedLeafId = '';
  cfg.readback.requireDeepFields = [];
  return cfg;
}

/** 商品快照：主图 3 张（minMain 默认 3），详情 1 张；标题 19 字（≥ min 15） */
function snapshot() {
  return {
    code: 'DY-REC-001',
    title: TITLE,
    category: '家居日用 > 沐浴桶',
    brand: '',
    reference: '100',
    shipping: '48小时发货',
    freight: '',
    main: [
      'https://img.test/main-1.jpg',
      'https://img.test/main-2.jpg',
      'https://img.test/main-3.jpg',
    ],
    detail: ['https://img.test/detail-1.jpg'],
    skus: [{ spec: '默认', group: '29.90', single: '39.90', stock: '10' }],
    attributes: {},
    sale: {},
    services: {},
    images: {},
  };
}

function makeTask(overrides = {}) {
  return { id: 'task-save-recovery', productSnapshot: snapshot(), apiDraft: {}, ...overrides };
}

/** patch 必须真的落到 task 上：classifyError 只看 task.saveAttemptedAt */
function makeContext(task) {
  const context = {
    patches: [],
    messages: [],
    guard() {},
    async step(_name, work) {
      return work();
    },
    patch(values, message) {
      context.patches.push(values || {});
      Object.assign(task, values || {});
      if (message) context.messages.push(message);
    },
  };
  return context;
}

const ok = (value) => ({ ok: true, status: 200, value });

/** dyPageApi 的脚本形如 `(async function dyPageApi(input) {...})({...})`，取尾部 JSON */
function apiPayload(script) {
  const at = script.lastIndexOf('})(');
  assert.ok(at > 0, '假 bridge 认不出 dyPageApi 调用');
  return JSON.parse(script.slice(at + 3, script.length - 1));
}

function detailValue() {
  return { code: 0, data: { product_id: PID, name: TITLE, status: 0, draft_status: 1 } };
}

function draftListValue() {
  return {
    code: 0,
    total: 1,
    data: { 0: { product_id: PID, name: TITLE, status: 0, draft_status: 1 } },
  };
}

function categoryValue(route) {
  const cid = (/[?&]cid=([^&]+)/.exec(route) || [])[1];
  const map = {
    0: [{ id: '1', name: '家居日用', enable: 1 }],
    1: [{ id: LEAF_CID, name: '沐浴桶', enable: 1 }],
    [LEAF_CID]: [],
  };
  return { code: 0, data: map[cid] ?? [] };
}

/**
 * 假 bridge：按脚本内容分流 dyPageApi / dyPageMeta / dyPageSession，
 * 并统计提交次数（addWithSchema + editWithSchema 的 POST）。
 */
function makeBridge(handlers = {}) {
  const stats = {
    submits: 0,
    creates: 0,
    edits: 0,
    detail: 0,
    schema: 0,
    categories: 0,
    list: 0,
    meta: 0,
    session: 0,
    routes: [],
  };

  function respond(route, method) {
    if (route.includes('/tproduct/addWithSchema') || route.includes('/tproduct/editWithSchema')) {
      const isCreate = route.includes('/tproduct/addWithSchema');
      stats.submits += 1;
      if (isCreate) stats.creates += 1;
      else stats.edits += 1;
      if (handlers.create) return handlers.create(stats.submits);
      return ok({ errno: 0, code: 0, msg: 'success', data: { product_id: PID } });
    }
    if (route.includes('/tproduct/previewDetail')) {
      stats.detail += 1;
      return handlers.detail ? handlers.detail(stats.detail) : ok(detailValue());
    }
    if (route.includes('/tproduct/getGoodsCategoryN')) {
      stats.categories += 1;
      return ok(categoryValue(route));
    }
    if (route.includes('/tproduct/getSchema')) {
      stats.schema += 1;
      return ok({ code: 0, data: { model: {}, context: { shop_id: SHOP_ID } } });
    }
    if (route.includes('/tproduct/list')) {
      stats.list += 1;
      return handlers.list ? handlers.list(stats.list) : ok(draftListValue());
    }
    throw new Error(`未预期的抖店接口：${method} ${route}`);
  }

  const bridge = {
    stats,
    async eval(script) {
      if (script.includes('"route"')) {
        const payload = apiPayload(script);
        stats.routes.push(`${payload.method} ${payload.route}`);
        return respond(payload.route, payload.method);
      }
      if (script.includes('"tokenCookie"')) {
        stats.meta += 1;
        return { ok: true, token: 'test-token', lid: '123456789012', bid: 'ffa_goods' };
      }
      stats.session += 1;
      return { ok: true, token: 'session-token', nToken: 'session-token' };
    },
  };
  return bridge;
}

function makeApi(bridge, checkIdentity = async () => {}) {
  const api = new DouyinApiDraft(bridge, 'C:\\temp\\douyin-save-recovery', checkIdentity);
  api.profileCache.set(shop.id, { profile: profile(), sources: ['test'] });
  return api;
}

async function run(api, task) {
  const context = makeContext(task);
  let error;
  try {
    await api.execute(task, shop, context, { readbackRetries: 2, readbackDelayMs: 0 });
  } catch (e) {
    error = e;
  }
  return { error, context };
}

test('1) 保存请求超时 → 落 save_uncertain，不重试提交', async () => {
  const bridge = makeBridge({
    create: () => {
      throw new Error('保存请求超时：页面 30s 内没有返回（模拟）');
    },
  });
  const api = makeApi(bridge);
  const task = makeTask();
  const { error } = await run(api, task);

  assert.ok(error, '超时必须抛出，不能静默成功');
  assert.match(String(error.message), /超时/);
  // 提交只发了一次，且没有第二次提交/没有重建
  assert.equal(bridge.stats.submits, 1, '保存只能提交一次');
  assert.equal(bridge.stats.creates, 1);
  assert.equal(bridge.stats.edits, 0);
  // 提交前已落保存意图，读回不会被误触发成重建
  assert.ok(task.saveAttemptedAt, 'pre_save 必须落 saveAttemptedAt');
  assert.equal(bridge.stats.detail, 0, '超时后不许自己偷偷读回');
  // 状态机口径：保存意图已落 → save_uncertain / recovery=readback
  const classified = classifyError(error, task);
  assert.ok(classified instanceof ExecutionError);
  assert.equal(classified.code, 'save_uncertain');
  assert.equal(classified.recovery, 'readback');
});

test('2) 返回成功但无 product_id → 不重建，转读回', async () => {
  const bridge = makeBridge({
    create: () => ok({ errno: 0, code: 0, msg: 'success', data: {} }),
  });
  const api = makeApi(bridge);
  const task = makeTask();
  const { error } = await run(api, task);

  assert.ok(error, '成功但没有商品编号必须抛，不能当成已保存');
  assert.ok(error instanceof ExecutionError);
  assert.equal(error.code, 'save_uncertain');
  assert.equal(error.recovery, 'readback', '不确定时必须把下一步指向读回');
  assert.match(error.message, /没有商品编号/);
  assert.equal(bridge.stats.submits, 1, '不许因为拿不到编号再补一次提交');
  assert.equal(bridge.stats.edits, 0);
  assert.equal(bridge.stats.detail, 0, '没有编号也无从读回，别乱发预览请求');
  assert.ok(task.saveAttemptedAt);
  assert.equal(task.apiDraft?.productId, undefined, '拿不到编号就不许伪造编号');
  assert.equal(classifyError(error, task).code, 'save_uncertain');
});

test('3) 读回延迟（首次无结果、后续有结果）→ 最终成功且只提交一次', async () => {
  const bridge = makeBridge({
    create: () => ok({ errno: 0, code: 0, msg: 'success', data: { product_id: PID } }),
    detail: (n) => (n === 1 ? ok({ code: 0, data: null }) : ok(detailValue())),
  });
  const api = makeApi(bridge);
  const task = makeTask();
  const { error, context } = await run(api, task);

  assert.equal(error, undefined, `读回延迟不该判失败：${error && error.message}`);
  assert.equal(bridge.stats.submits, 1, '重试读回不等于重新提交');
  assert.equal(bridge.stats.creates, 1);
  assert.equal(bridge.stats.edits, 0);
  assert.equal(bridge.stats.detail, 2, '首次读不到 → 再读一次');
  assert.equal(task.goodsId, PID);
  assert.equal(task.apiDraft?.productId, PID);
  const checks = (context.patches.find((p) => p.backendChecks) || {}).backendChecks || [];
  assert.ok(checks.length > 0, '读回必须留下核对证据');
  assert.equal(
    checks.filter((c) => c.key === 'title')[0]?.status,
    'passed',
    '标题读回必须严格核对通过',
  );
});

test('4) 应用重启恢复（saveAttemptedAt + product_id）→ 只读回，不调 addWithSchema', async () => {
  const bridge = makeBridge();
  const api = makeApi(bridge);
  const task = makeTask({
    saveAttemptedAt: '2026-11-29T10:00:00.000Z',
    apiDraft: { productId: PID },
  });
  const { error } = await run(api, task);

  assert.equal(error, undefined, `重启恢复只该读回：${error && error.message}`);
  assert.equal(bridge.stats.submits, 0, '重启恢复绝不许再提交');
  assert.equal(bridge.stats.creates, 0);
  assert.equal(bridge.stats.edits, 0);
  assert.equal(bridge.stats.categories, 0, '恢复路径不重建类目链');
  assert.equal(bridge.stats.schema, 0, '恢复路径不重新取新建 schema');
  assert.equal(bridge.stats.detail, 1);
  assert.equal(task.goodsId, PID);
  assert.ok(task.backendChecks && task.backendChecks.length > 0);
});

test('5) 执行中店铺身份变化 → preflight 拦停，不调用保存', async () => {
  const bridge = makeBridge();
  let identityCalls = 0;
  const checkIdentity = async () => {
    identityCalls += 1;
    throw new ExecutionError(
      'shop_changed',
      '执行中店铺身份变了：后台当前店铺不是「恢复测试店铺」',
      'confirm_shop',
    );
  };
  const api = makeApi(bridge, checkIdentity);
  const task = makeTask();
  const { error } = await run(api, task);

  assert.ok(error, '身份变化必须拦停');
  assert.ok(error instanceof ExecutionError);
  assert.equal(error.code, 'shop_changed');
  assert.equal(error.recovery, 'confirm_shop');
  assert.equal(identityCalls, 1, 'preflight 只复核一次');
  assert.equal(bridge.stats.submits, 0, '不许提交');
  assert.equal(bridge.stats.detail, 0);
  assert.equal(bridge.stats.meta, 0, 'checkIdentity 在取 token 之前就把执行拦住了');
  assert.ok(bridge.stats.schema >= 1, '说明已经走到执行中段才被拦下，而不是开头就退出');
  assert.equal(task.saveAttemptedAt, undefined, '被拦停时不该落保存意图');
  assert.equal(classifyError(error, task).code, 'shop_changed', 'shop_changed 不许被改写成 save_uncertain');
});
