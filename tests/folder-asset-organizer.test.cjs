const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  assertSafeMediaFolder,
  organizeFolderImages,
  scanFolderImages,
} = require('../dist-electron/electron/folder-asset-organizer');
const { Store } = require('../dist-electron/electron/store');
const { CategoryAdaptationStore } = require('../dist-electron/electron/category-adaptation');
const { CopilotService } = require('../dist-electron/electron/copilot-service');

/** 生成指定宽高的合法 PNG（仅写极小 IHDR+IDAT，用于单测像素尺寸识别与去重）。 */
function makePng(width, height, seedByte = 1) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(Buffer.from([0, seedByte, seedByte, seedByte]));
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('assertSafeMediaFolder 拒绝盘符根目录与系统/敏感配置目录，防止越权扫描', () => {
  assert.throws(() => assertSafeMediaFolder('C:\\'), /磁盘根目录/);
  assert.throws(() => assertSafeMediaFolder('C:\\Windows\\System32'), /敏感配置目录|系统目录/);
  assert.throws(
    () => assertSafeMediaFolder('C:\\Users\\Administrator\\.ssh'),
    /敏感配置目录|系统目录/,
  );
  assert.throws(
    () => assertSafeMediaFolder('C:\\Users\\Administrator\\AppData\\Roaming'),
    /敏感配置目录|系统目录/,
  );
  assert.doesNotThrow(() => assertSafeMediaFolder('D:\\新品素材\\羽绒服01'));
});

test('scanFolderImages 0 Token 本地初筛：自动过滤小图标、坏文件并按 SHA-256 去重', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-scan-'));
  try {
    const sq1 = makePng(800, 800, 10);
    fs.writeFileSync(path.join(dir, 'IMG_001.png'), sq1);
    fs.writeFileSync(path.join(dir, 'IMG_001_copy.png'), sq1); // 重复图
    fs.writeFileSync(path.join(dir, 'tiny_icon.png'), makePng(120, 120, 20)); // 小图
    fs.writeFileSync(path.join(dir, 'broken.jpg'), Buffer.from('not-an-image')); // 坏图
    fs.writeFileSync(path.join(dir, 'long_999.png'), makePng(750, 1600, 30)); // 详情长图

    const scan = await scanFolderImages(dir);
    assert.equal(scan.totalFilesFound, 5);
    assert.equal(scan.duplicateCount, 1);
    assert.equal(scan.skippedSmallCount, 1);
    assert.equal(scan.skippedInvalidCount, 1);
    assert.equal(scan.images.length, 2);
    assert.equal(scan.images[0].aspectCategory, 'square');
    assert.equal(scan.images[1].aspectCategory, 'long_detail');

    // 无视觉模型时优雅降级物理规则分类
    const heuristic = await organizeFolderImages(dir, { visionBackend: null });
    assert.equal(heuristic.usedVision, false);
    assert.equal(heuristic.main.length, 1);
    assert.equal(heuristic.detail.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('organizeFolderImages 视觉模型看图分类排序、识别颜色 SKU、拦截越界幻觉编号并接入 Copilot 建品', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-vision-'));
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-db-'));
  const store = await Store.open(dbDir);
  try {
    fs.writeFileSync(path.join(dir, 'a1.png'), makePng(800, 800, 1));
    fs.writeFileSync(path.join(dir, 'a2.png'), makePng(800, 800, 2));
    fs.writeFileSync(path.join(dir, 'a3.png'), makePng(750, 1500, 3));
    fs.writeFileSync(path.join(dir, 'a4.png'), makePng(800, 800, 4));

    let requestedUrl = '';
    const organized = await organizeFolderImages(dir, {
      visionBackend: {
        kind: 'gemini',
        baseUrl: 'https://relay.example.com/v1beta',
        model: 'gemini-2.5-flash-image-preview',
        apiKey: 'AIza-demo',
      },
      fetch: async (url) => {
        requestedUrl = url;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          titleDraft: '连帽保暖白鸭绒羽绒服',
                          categoryHint: '男装 > 羽绒服',
                          sellingPoints: ['85%白鸭绒', '防风防泼水'],
                          inferredAttributes: { 填充物: '白鸭绒' },
                          main: [2, 1, 999], // 999 越界编号必须被安全忽略
                          detail: [3],
                          skuColors: [{ color: '黑色', imageIndex: 1 }],
                          discard: [{ index: 4, reason: '带竞品水印' }],
                        }),
                      },
                    ],
                  },
                },
              ],
            };
          },
        };
      },
    });

    assert.match(requestedUrl, /models\/gemini-2\.5-flash:generateContent/);
    assert.equal(organized.usedVision, true);
    assert.equal(organized.titleDraft, '连帽保暖白鸭绒羽绒服');
    assert.deepEqual(
      organized.main.map((i) => i.fileName),
      ['a2.png', 'a1.png'],
    );
    assert.deepEqual(
      organized.detail.map((i) => i.fileName),
      ['a3.png'],
    );
    assert.equal(organized.skuColors.length, 1);
    assert.equal(organized.skuColors[0].color, '黑色');
    assert.equal(organized.discarded.length, 1);
    assert.equal(organized.discarded[0].image.fileName, 'a4.png');

    // 验证 Copilot organize_folder_assets 端到端自动建品并生成确认卡
    store.saveShop(
      {
        id: 'shop-pdd-f',
        name: '男装旗舰店',
        platform: 'pdd',
        account: 'u1',
        accountKind: 'sub',
        status: 'connected',
        updatedAt: new Date().toISOString(),
      },
      '',
    );
    const adaptStore = new CategoryAdaptationStore(store);
    let round = 0;
    const copilot = new CopilotService({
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
                    id: 'f1',
                    type: 'function',
                    function: {
                      name: 'organize_folder_assets',
                      arguments: JSON.stringify({
                        folderPath: dir,
                        shopId: 'shop-pdd-f',
                        category: '男装 > 羽绒服',
                        groupPrice: '299',
                      }),
                    },
                  },
                ],
              },
            };
          }
          return { message: { role: 'assistant', content: '已整理完成并建品。' } };
        },
      }),
      probeAndAdaptCategory: async () => {
        throw new Error('offline');
      },
      getVisionBackend: async () => null,
      importImageFiles: async (paths) =>
        paths.map((fp, i) => ({
          id: `imp_${i}`,
          name: path.basename(fp),
          url: `media://imp_${i}`,
          bytes: 50000,
          width: 800,
          height: 800,
          format: 'png',
        })),
    });

    const chatRes = await copilot.chat({
      messages: [{ role: 'user', content: `帮我整理 ${dir}` }],
    });
    const draftCard = chatRes.actions.find((a) => a.kind === 'create_and_start_draft');
    assert.ok(draftCard);
    const prod = store.all('products').find((p) => p.id === draftCard.productId);
    assert.ok(prod);
    assert.equal(prod.main.length, 3); // 3 张 800x800 方图
    assert.equal(prod.detail.length, 1); // 1 张 750x1500 长图
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
});
