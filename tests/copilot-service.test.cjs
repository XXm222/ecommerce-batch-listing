const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../dist-electron/electron/store');
const { CategoryAdaptationStore } = require('../dist-electron/electron/category-adaptation');
const { CopilotService } = require('../dist-electron/electron/copilot-service');
const { newProduct } = require('../dist-electron/src/domain');

test('CopilotService 未配置模型时引导打开 Agent 模型设置', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-test-'));
  const store = await Store.open(dir);
  try {
    const svc = new CopilotService({
      store,
      adaptationStore: new CategoryAdaptationStore(store),
      getModelClient: async () => null,
      probeAndAdaptCategory: async () => {
        throw new Error('should not call');
      },
    });
    const res = await svc.chat({ messages: [{ role: 'user', content: '帮我查失败任务' }] });
    assert.match(res.reply, /Agent 模型/);
    assert.equal(res.actions.length, 1);
    assert.equal(res.actions[0].kind, 'open_agent_settings');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CopilotService 多轮工具调用：查工作台 -> 探测适配类目 -> 补本地属性 -> 生成导出/诊断卡片，拦截未授权工具', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-tools-'));
  const store = await Store.open(dir);
  try {
    const adaptStore = new CategoryAdaptationStore(store);
    const p = newProduct();
    p.code = 'TEE-001';
    p.title = '纯棉男装T恤';
    p.category = '男装 > T恤';
    store.saveProducts([p], []);
    store.saveShop(
      {
        id: 'shop-pdd-1',
        name: '男装一号店',
        platform: 'pdd',
        account: 'demo',
        accountKind: 'sub',
        status: 'connected',
        updatedAt: new Date().toISOString(),
      },
      '',
    );

    let round = 0;
    const svc = new CopilotService({
      store,
      adaptationStore: adaptStore,
      getModelClient: async () => ({
        modelName: 'mock-copilot-model',
        async complete() {
          round += 1;
          if (round === 1) {
            return {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'c1',
                    type: 'function',
                    function: { name: 'get_workspace_summary', arguments: '{}' },
                  },
                  {
                    id: 'c2',
                    type: 'function',
                    function: {
                      name: 'probe_and_adapt_category',
                      arguments: JSON.stringify({ shopId: 'shop-pdd-1', category: '男装 > T恤' }),
                    },
                  },
                ],
              },
            };
          }
          if (round === 2) {
            return {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'c3',
                    type: 'function',
                    function: {
                      name: 'patch_product_attributes',
                      arguments: JSON.stringify({
                        productCode: 'TEE-001',
                        attributes: { 面料材质: '棉' },
                      }),
                    },
                  },
                  {
                    id: 'c4',
                    type: 'function',
                    function: {
                      name: 'prepare_diagnostic_report',
                      arguments: JSON.stringify({ platform: 'pdd', categoryPath: '男装 > T恤' }),
                    },
                  },
                  {
                    id: 'c5',
                    type: 'function',
                    function: { name: 'rm_rf_evil_tool', arguments: '{}' },
                  },
                ],
              },
            };
          }
          return {
            message: {
              role: 'assistant',
              content:
                '已完成男装 T 恤类目适配，并把 TEE-001 的面料材质补齐为「棉」。点下方按钮可导出专属 Excel。',
            },
          };
        },
      }),
      probeAndAdaptCategory: async (input) => {
        const profile = adaptStore.upsert({
          platform: 'pdd',
          shopId: input.shopId,
          shopName: '男装一号店',
          categoryPath: '男装 > T恤',
          catId: 555,
          freightTemplates: ['包邮模板'],
          shippingDefault: '48小时内发货',
          properties: [
            { name: '面料材质', required: true, controlType: 'single', options: ['棉'] },
          ],
          defaultValues: { 面料材质: '棉' },
          source: 'agent',
        });
        return { profile, mappedCount: 1, unresolved: [] };
      },
    });

    const res = await svc.chat({
      messages: [{ role: 'user', content: '帮我适配男装T恤类目并补齐 TEE-001 属性' }],
    });

    assert.equal(res.usedModel, 'mock-copilot-model');
    assert.match(res.reply, /已完成男装 T 恤类目适配/);
    assert.equal(res.toolLogs.length, 5);
    assert.equal(res.toolLogs[4].name, 'rm_rf_evil_tool');
    assert.equal(res.toolLogs[4].ok, false);
    assert.ok(res.actions.some((a) => a.kind === 'export_category_excel'));
    assert.ok(res.actions.some((a) => a.kind === 'open_diagnostic'));

    // 确认本地商品属性已真正落库更新
    const updated = store.all('products').find((x) => x.code === 'TEE-001');
    assert.equal(updated.attributes.find((a) => a.name === '面料材质')?.value, '棉');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CopilotService create_product_from_brief：按素材+附带图片自动适配店铺类目建品入库并弹出存草稿确认卡', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-brief-'));
  const store = await Store.open(dir);
  try {
    const adaptStore = new CategoryAdaptationStore(store);
    store.saveShop(
      {
        id: 'shop-pdd-2',
        name: '男装二号店',
        platform: 'pdd',
        account: 'demo2',
        accountKind: 'sub',
        status: 'connected',
        updatedAt: new Date().toISOString(),
      },
      '',
    );
    store.saveAssets([
      {
        id: 'asset-main-1',
        name: 'down-main.jpg',
        url: 'media://asset-main-1',
        bytes: 120000,
        width: 800,
        height: 800,
        format: 'jpeg',
      },
      {
        id: 'asset-detail-1',
        name: 'down-detail.jpg',
        url: 'media://asset-detail-1',
        bytes: 180000,
        width: 900,
        height: 1200,
        format: 'jpeg',
      },
    ]);
    adaptStore.upsert({
      platform: 'pdd',
      shopId: 'shop-pdd-2',
      shopName: '男装二号店',
      categoryPath: '男装 > 羽绒服',
      catId: 9988,
      freightTemplates: ['羽绒服包邮模板'],
      shippingDefault: '48小时内发货',
      properties: [
        { name: '填充物', required: true, controlType: 'single', options: ['白鸭绒', '白鹅绒'] },
        { name: '含绒量', required: true, controlType: 'text', options: [] },
      ],
      defaultValues: { 填充物: '白鸭绒' },
      source: 'agent',
    });

    let round = 0;
    const svc = new CopilotService({
      store,
      adaptationStore: adaptStore,
      getModelClient: async () => ({
        modelName: 'mock-copilot',
        async complete() {
          round += 1;
          if (round === 1) {
            return {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'b1',
                    type: 'function',
                    function: {
                      name: 'create_product_from_brief',
                      arguments: JSON.stringify({
                        shopId: 'shop-pdd-2',
                        title: '黑色连帽羽绒服 白鸭绒 85% 360g',
                        category: '男装 > 羽绒服',
                        skus: [
                          { spec: '黑色 / L', groupPrice: '299', stock: '50' },
                          { spec: '黑色 / XL', groupPrice: '299', stock: '50' },
                        ],
                        attributes: { 含绒量: '85%' },
                      }),
                    },
                  },
                ],
              },
            };
          }
          return {
            message: {
              role: 'assistant',
              content: '已按「男装二号店」羽绒服类目建好商品资料，点击下方按钮确认推送存草稿！',
            },
          };
        },
      }),
      probeAndAdaptCategory: async () => {
        throw new Error('cache hit should avoid probe');
      },
    });

    const res = await svc.chat({
      messages: [{ role: 'user', content: '帮我把这件羽绒服按男装二号店存草稿' }],
      attachedAssets: [
        { id: 'asset-main-1', name: 'down-main.jpg', role: 'main' },
        { id: 'asset-detail-1', name: 'down-detail.jpg', role: 'detail' },
      ],
    });

    const draftCard = res.actions.find((a) => a.kind === 'create_and_start_draft');
    assert.ok(draftCard);
    assert.equal(draftCard.shopId, 'shop-pdd-2');
    assert.ok(res.actions.some((a) => a.kind === 'export_category_excel'));

    const created = store.all('products').find((p) => p.id === draftCard.productId);
    assert.ok(created);
    assert.equal(created.category, '男装 > 羽绒服');
    assert.equal(created.freight, '羽绒服包邮模板');
    assert.equal(created.main.length, 1);
    assert.equal(created.detail.length, 1);
    assert.equal(created.skus.length, 2);
    assert.equal(created.attributes.find((a) => a.name === '填充物')?.value, '白鸭绒');
    assert.equal(created.attributes.find((a) => a.name === '含绒量')?.value, '85%');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
