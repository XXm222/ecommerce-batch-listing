const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../dist-electron/electron/store');
const { ShopService } = require('../dist-electron/electron/shop-service');
const { CategoryAdaptationStore } = require('../dist-electron/electron/category-adaptation');
const { CopilotService } = require('../dist-electron/electron/copilot-service');
const { buildSanitizedDiagnosticBundle } = require('../dist-electron/electron/diagnostic-bundle');
const { newProduct } = require('../dist-electron/src/domain');

test('回归 Bug#3（男装羽绒服 form_changed 防重保护 + 掉进页面慢速模式耗时排查）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-bug3-'));
  const store = await Store.open(dir);
  try {
    const shop = {
      id: 'shop-men-1',
      name: '男装一号店',
      platform: 'pdd',
      account: 'men_shop:01',
      credentialsSaved: true,
      updatedAt: new Date().toISOString(),
    };
    store.saveShop(shop, 'enc-pwd');
    const p = newProduct();
    p.code = 'DOWN-001';
    p.title = '黑色连帽羽绒服 白鸭绒 绒子含量85% 充绒量360g 拉链外套';
    p.category = '男装 > 羽绒服';
    store.saveProducts([p], []);

    // 复现真实场景：旧任务已有 goodsId，改资料后报 form_changed，且未走 pdd_api（掉进页面模拟模式耗时 145 秒）
    store.saveTasks([
      {
        id: 'task-down-1',
        shopId: shop.id,
        productId: p.id,
        platform: 'pdd',
        code: p.code,
        title: p.title,
        status: 'failed',
        goodsId: '9988776655',
        executionMode: undefined,
        productSnapshot: p,
        shopSnapshot: shop,
        error: {
          code: 'form_changed',
          message: '资料已更新，重新开始前先核对旧商品是否已保存',
          recovery: 'restart_form',
        },
        timings: [
          { name: '上传主图与详情图', step: 'images', durationMs: 42000, status: 'done' },
          { name: '页面模拟填写SKU规格', step: 'sku', durationMs: 103000, status: 'done' },
        ],
        logs: [{ time: new Date().toISOString(), message: '运营已将最新版商品资料用于此任务' }],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    let inspectedPayload = null;
    let round = 0;
    const copilot = new CopilotService({
      store,
      adaptationStore: new CategoryAdaptationStore(store),
      getModelClient: async () => ({
        modelName: 'mock-reg',
        async complete(messages) {
          round += 1;
          if (round === 1) {
            return {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'i1',
                    type: 'function',
                    function: {
                      name: 'inspect_failed_task',
                      arguments: JSON.stringify({ taskId: 'task-down-1' }),
                    },
                  },
                ],
              },
            };
          }
          const toolMsg = messages.find((m) => m.role === 'tool');
          inspectedPayload = JSON.parse(toolMsg.content);
          return {
            message: {
              role: 'assistant',
              content: '已定位：防重保护触发且掉进了页面模式。',
            },
          };
        },
      }),
      probeAndAdaptCategory: async () => {
        throw new Error('unused');
      },
    });

    await copilot.chat({ messages: [{ role: 'user', content: '羽绒服为什么报错且特别慢？' }] });
    assert.ok(inspectedPayload);
    assert.equal(inspectedPayload.errorCode, 'form_changed');
    assert.equal(inspectedPayload.hasGoodsId, true);
    assert.equal(inspectedPayload.isPageFallback, true);
    assert.equal(inspectedPayload.executionMode, 'page_dom');
    assert.equal(inspectedPayload.stepTimings.length, 2);
    assert.equal(inspectedPayload.stepTimings[1].ms, 103000);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('回归 Bug#9（比特浏览器一键免密导店支持拼多多/淘宝/抖店，同时保留非比特店铺密码校验）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-bug9-'));
  const store = await Store.open(dir);
  try {
    const shopService = new ShopService(store, async (plain) => `enc:${plain}`);

    // 1) 绑定比特浏览器窗口时，拼多多/淘宝/抖店均支持免密浏览器态导入
    for (const [idx, platform] of ['pdd', 'taobao', 'douyin'].entries()) {
      const saved = await shopService.save({
        platform,
        name: `比特免密店_${platform}`,
        account: `bit_${idx + 1}_abcdef`,
        password: '',
        loginMode: 'sms',
        browserProfile: {
          provider: 'bitbrowser',
          profileId: `prof_${platform}_${idx + 1}`,
          profileSeq: idx + 1,
          profileName: `窗口#${idx + 1}`,
        },
      });
      assert.equal(saved.platform, platform);
      assert.equal(saved.loginMode, 'sms');
      assert.equal(saved.credentialsSaved, false);
      assert.equal(saved.browserProfile?.profileId, `prof_${platform}_${idx + 1}`);
    }

    // 2) 未绑定比特浏览器时，拼多多仍不允许无密码保存（防回归破坏原有校验）
    await assert.rejects(
      () =>
        shopService.save({
          platform: 'pdd',
          name: '普通拼多多店',
          account: 'normal_pdd_acc',
          password: '',
          loginMode: 'sms',
        }),
      /密码|短信登录/,
    );
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('回归 Bug#10（脱敏诊断包 200KB 体积硬限制与极端大类目自动裁剪）', () => {
  const hugeSpecs = Array.from({ length: 60 }, (_, i) => ({
    name: `属性_${i}`,
    required: i < 10,
    controlType: 'single',
    options: Array.from(
      { length: 80 },
      (_, j) => `超长测试选项文本内容_${i}_${j}_${'X'.repeat(40)}`,
    ),
  }));
  const bundle = buildSanitizedDiagnosticBundle({
    appVersion: '0.2.3',
    platform: 'pdd',
    categoryPath: '百货 > 收纳',
    propertySpecs: hugeSpecs,
  });
  const size = Buffer.byteLength(JSON.stringify(bundle), 'utf8');
  assert.ok(size <= 200 * 1024, `bundle size ${size} exceeded 200KB`);
});
