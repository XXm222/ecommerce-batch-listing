const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const {
  computeCenterCropRect,
  fitGeneratedImageToAsset,
} = require('../dist-electron/electron/ai-image-fit');
const { imageProblems } = require('../dist-electron/src/domain');

// 最小合法 JPEG 与 PNG 头构造器（用于注入假 nativeImage 验证压缩阶梯与落盘）
function makeFakePng(width, height, padBytes = 0) {
  const buf = Buffer.alloc(33 + padBytes);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length = 13
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 2; // color type
  return buf;
}

test('computeCenterCropRect 针对偏比例图片正确计算居中裁切框', () => {
  // 1600x800 裁成 1:1 -> 应取中间 800x800 (x=400, y=0)
  assert.deepEqual(computeCenterCropRect(1600, 800, 800, 800), {
    x: 400,
    y: 0,
    width: 800,
    height: 800,
  });
  // 800x1600 裁成 3:4 -> 目标宽800高1067，居中 y=266
  const r2 = computeCenterCropRect(800, 1600, 900, 1200);
  assert.equal(r2.x, 0);
  assert.equal(r2.width, 800);
  assert.ok(Math.abs(r2.width * 4 - r2.height * 3) <= 4);
});

test('fitGeneratedImageToAsset 自动裁切偏比例图并把超 3MB 主图压到合规且通过 imageProblems', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-img-fit-'));
  try {
    const rawOversized = makeFakePng(1792, 1024, 3_400_000);
    const qualities = [];
    const fakeProcessor = {
      fitToDimensions(_bytes, targetW, targetH, opts) {
        qualities.push(opts.jpegQuality);
        // 模拟高画质 JPEG 依然 >3MB，降到 85 时降到 420KB
        const pad = opts.jpegQuality >= 92 ? 3_200_000 : 420_000;
        return makeFakePng(targetW, targetH, pad);
      },
    };

    const asset = await fitGeneratedImageToAsset(
      {
        rawBytes: rawOversized,
        fileName: 'ai-main-1.jpg',
        slotGroup: 'main',
        platform: 'taobao',
        targetWidth: 800,
        targetHeight: 800,
        assetsDir: dir,
      },
      { processor: fakeProcessor },
    );

    assert.equal(asset.width, 800);
    assert.equal(asset.height, 800);
    assert.ok(asset.bytes < 3 * 1024 * 1024);
    assert.ok(qualities.length >= 2);
    assert.deepEqual(imageProblems(asset, 'main', true), []);
    assert.deepEqual(imageProblems(asset, 'main', false), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('fitGeneratedImageToAsset 对超 3MB 详情图同样执行降质量压缩保护', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-img-fit-detail-'));
  try {
    const rawOversized = makeFakePng(1024, 1536, 3_500_000);
    const qualities = [];
    const fakeProcessor = {
      fitToDimensions(_bytes, targetW, targetH, opts) {
        qualities.push(opts.jpegQuality);
        const pad = opts.jpegQuality >= 92 ? 3_300_000 : 650_000;
        return makeFakePng(targetW, targetH, pad);
      },
    };

    const asset = await fitGeneratedImageToAsset(
      {
        rawBytes: rawOversized,
        fileName: 'ai-detail-1.jpg',
        slotGroup: 'detail',
        platform: 'pdd',
        targetWidth: 900,
        targetHeight: 1200,
        assetsDir: dir,
      },
      { processor: fakeProcessor },
    );
    assert.ok(qualities.length >= 2);
    assert.ok(asset.bytes < 3 * 1024 * 1024);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
