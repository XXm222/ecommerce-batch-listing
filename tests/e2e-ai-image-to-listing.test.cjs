const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { Store } = require('../dist-electron/electron/store');
const { AiImageConfigService } = require('../dist-electron/electron/ai-image-config');
const { AiImageService } = require('../dist-electron/electron/ai-image-service');
const { saveImageBytes } = require('../dist-electron/electron/importer');
const { TaskRunner, prepareTasks } = require('../dist-electron/electron/task-runner');
const { newProduct } = require('../dist-electron/src/domain');

function makeFakePng(width, height, seedByte = 0) {
  const buf = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  buf[60] = seedByte;
  return buf;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(check, timeoutMs = 4000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await delay(15);
  }
  throw new Error('waitUntil timed out');
}

const fakeEncrypt = async (s) => Buffer.from(s, 'utf8').toString('base64');
const fakeDecrypt = (s) => Buffer.from(s, 'base64').toString('utf8');

test('端到端闭环：AI 生图 -> 确认写入商品库 -> 多店并发选店（含差异化防重）-> 上架执行器收到完整正确动作', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'e2e-ai-to-listing-'));
  const assetsDir = path.join(dir, 'assets');
  await fs.mkdir(assetsDir, { recursive: true });
  const store = await Store.open(dir);

  try {
    const cfg = new AiImageConfigService(store, fakeEncrypt, fakeDecrypt);
    const aiService = new AiImageService(store, cfg, () => assetsDir);

    // 1. 准备两家绑定独立比特窗口的拼多多店铺
    const shop1 = {
      id: 'shop-bit-3',
      name: '星选家居旗舰店',
      account: 'Xingxuan:01',
      credentialsSaved: true,
      platform: 'pdd',
      updatedAt: new Date().toISOString(),
      browserProfile: {
        provider: 'bitbrowser',
        profileId: 'bit-prof-3',
        profileSeq: 3,
        profileName: '拼多多主力店',
      },
    };
    const shop2 = {
      id: 'shop-bit-5',
      name: '优品工厂直营店',
      account: 'Youpin:02',
      credentialsSaved: true,
      platform: 'pdd',
      updatedAt: new Date().toISOString(),
      browserProfile: {
        provider: 'bitbrowser',
        profileId: 'bit-prof-5',
        profileSeq: 5,
        profileName: '拼多多二号店',
      },
    };
    store.saveShop(shop1, 'secret');
    store.saveShop(shop2, 'secret');

    // 2. 准备 1 件带基础类目/运费的商品，模拟从商品库带入 AI 生图工作台重新出图
    const baseProd = newProduct();
    baseProd.code = 'MJ-2026';
    baseProd.title = '旧标题筋膜枪';
    baseProd.category = '运动按摩器材';
    baseProd.brand = '无品牌';
    baseProd.reference = '299';
    baseProd.freight = '包邮模板';
    baseProd.shipping = '48小时内发货';
    baseProd.skus = [
      { spec: '曜石黑【标配4头】', group: '100', single: '120', stock: '500', code: 'MJ-BLK' },
    ];
    baseProd.savedAt = new Date().toISOString();
    store.saveProducts([baseProd]);

    // 3. AI 生成平台标题与分镜方案（真实调用 AiImageService.generateTitles + planSlots）
    const titleRes = await aiService.generateTitles({
      platforms: ['pdd'],
      productDescription:
        '德国无刷电机便携静音筋膜枪，38dB超静音，12mm深层按摩，Type-C快充30天续航，送4个按摩头',
    });
    const pddTitle = titleRes.titles.pdd?.title;
    assert.ok(pddTitle && pddTitle.length > 0, '必须产出拼多多合规标题');

    const planRes = await aiService.planSlots({
      platform: 'pdd',
      title: pddTitle,
      productDescription: '便携静音筋膜枪 38dB无刷电机 Type-C快充',
      templateId: 'auto',
      mainCount: 3,
      detailCount: 2,
    });
    assert.equal(planRes.slots.filter((s) => s.group === 'main').length, 3);
    assert.equal(planRes.slots.filter((s) => s.group === 'detail').length, 2);

    // 4. 写入 3 张合规 800x800 主图 + 2 张 750x1000 详情图资产（模拟 AI 生图出图落盘）
    const main1 = await saveImageBytes(makeFakePng(800, 800, 1), 'ai-main-1.png', assetsDir);
    const main2 = await saveImageBytes(makeFakePng(800, 800, 2), 'ai-main-2.png', assetsDir);
    const main3 = await saveImageBytes(makeFakePng(800, 800, 3), 'ai-main-3.png', assetsDir);
    const detail1 = await saveImageBytes(makeFakePng(750, 1000, 4), 'ai-detail-1.png', assetsDir);
    const detail2 = await saveImageBytes(makeFakePng(750, 1000, 5), 'ai-detail-2.png', assetsDir);
    store.saveAssets([main1, main2, main3, detail1, detail2]);

    // 5. 确认图片并写入商品库（对应点击「确认图片并选择店铺上架」）
    const committed = aiService.commitProduct({
      platform: 'pdd',
      existingProductId: baseProd.id,
      replaceExistingImages: true,
      productInfo: { title: pddTitle },
      slots: [
        { group: 'main', assetId: main1.id },
        { group: 'main', assetId: main2.id },
        { group: 'main', assetId: main3.id },
        { group: 'detail', assetId: detail1.id },
        { group: 'detail', assetId: detail2.id },
      ],
    });
    assert.equal(
      committed.issues.length,
      0,
      `提交后的商品应直接通过校验，实际问题: ${committed.issues.join('；')}`,
    );
    assert.equal(committed.product.main.length, 3);
    assert.equal(committed.product.detail.length, 2);

    // 6. 在「选择目标店铺」中同时勾选 2 家店铺并开启差异化防重 -> 调用 prepareTasks
    const [taskId1] = prepareTasks(store, {
      shopId: shop1.id,
      productIds: [committed.product.id],
      listingRule: null,
    });
    const [taskId2] = prepareTasks(store, {
      shopId: shop2.id,
      productIds: [committed.product.id],
      listingRule: {
        priceMode: 'percent',
        priceValue: 10,
        priceEnding: '.9',
        mainImageOrder: 'rotate',
        skuCodePrefix: 'S2-',
        titlePrefix: '【热销】',
      },
    });

    // 7. 启动真实 TaskRunner 并发执行，记录上架适配器收到的每一个动作参数
    let inFlight = 0;
    let maxInFlight = 0;
    const receivedActions = [];

    const runner = new TaskRunner(
      store,
      dir,
      () => ({
        async execute(task, shop, ctx) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            const product = task.productSnapshot;
            const mainAssetIds = product.main.map((name) => product.images[name]?.id);
            const detailAssetIds = product.detail.map((name) => product.images[name]?.id);
            receivedActions.push({
              shopId: shop.id,
              shopName: shop.name,
              bitProfileId: shop.browserProfile?.profileId,
              bitProfileSeq: shop.browserProfile?.profileSeq,
              title: product.title,
              skuGroup: product.skus[0]?.group,
              skuSingle: product.skus[0]?.single,
              skuCode: product.skus[0]?.code,
              mainOrder: [...product.main],
              mainAssetIds,
              detailAssetIds,
            });
            await delay(350);
            const goodsId = `DRAFT_${shop.browserProfile?.profileSeq}`;
            ctx.patch(
              {
                status: 'succeeded',
                goodsId,
                result: {
                  goodsId,
                  status: '草稿已保存',
                  shopName: shop.name,
                  title: product.title,
                  verifiedAt: new Date().toISOString(),
                },
              },
              '草稿已保存',
            );
          } finally {
            inFlight -= 1;
          }
        },
      }),
      (err) => {
        throw err;
      },
      async () => {},
      () => 3,
    );

    runner.start([taskId1, taskId2]);
    await waitUntil(() => {
      const tasks = store.all('tasks');
      return (
        tasks.find((t) => t.id === taskId1)?.status === 'succeeded' &&
        tasks.find((t) => t.id === taskId2)?.status === 'succeeded'
      );
    });

    // 8. 严格断言上架端收到的并发动作完全准确
    assert.equal(maxInFlight, 2, '两家绑定独立比特窗口的店铺必须并发执行');
    assert.equal(receivedActions.length, 2);

    const action1 = receivedActions.find((a) => a.shopId === shop1.id);
    const action2 = receivedActions.find((a) => a.shopId === shop2.id);
    assert.ok(action1 && action2);

    // 店铺 1：原价、原标题、原 AI 主图/详情图顺序、比特窗口 #3
    assert.equal(action1.bitProfileId, 'bit-prof-3');
    assert.equal(action1.title, pddTitle);
    assert.equal(action1.skuGroup, '100');
    assert.equal(action1.skuSingle, '120');
    assert.equal(action1.skuCode, 'MJ-BLK');
    assert.deepEqual(action1.mainAssetIds, [main1.id, main2.id, main3.id]);
    assert.deepEqual(action1.detailAssetIds, [detail1.id, detail2.id]);

    // 店铺 2：加价 +10% 尾数 .9、标题前缀、SKU 前缀、首图轮换防重、比特窗口 #5
    assert.equal(action2.bitProfileId, 'bit-prof-5');
    assert.ok(action2.title.startsWith('【热销】'));
    assert.equal(action2.skuGroup, '110.9');
    assert.equal(action2.skuSingle, '132.9');
    assert.equal(action2.skuCode, 'S2-MJ-BLK');
    assert.equal(action2.mainAssetIds.length, 3);
    assert.notEqual(
      action2.mainAssetIds[0],
      action1.mainAssetIds[0],
      '2号店首图必须与1号店轮换错开',
    );
    assert.deepEqual(action2.detailAssetIds, [detail1.id, detail2.id]);

    // 最终任务状态与草稿编号正确落盘
    const final1 = store.all('tasks').find((t) => t.id === taskId1);
    const final2 = store.all('tasks').find((t) => t.id === taskId2);
    assert.equal(final1.goodsId, 'DRAFT_3');
    assert.equal(final2.goodsId, 'DRAFT_5');
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
