'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  evaluateAppHealth,
  verifyShippedFiles,
  TEMPLATE_MIN_BYTES,
} = require(path.join(__dirname, '..', 'dist-electron', 'electron', 'app-health.js'));

const healthy = {
  version: '0.2.6',
  electron: '44.4.0',
  packaged: true,
  assetsPresent: true,
  templates: [
    { name: '抖店商品资料模板.xlsx', bytes: 11821 },
    { name: '抖店商品资料示例.xlsx', bytes: 28563 },
    { name: '商品资料模板.xlsx', bytes: 12362 },
    { name: '淘宝商品资料模板.xlsx', bytes: 9960 },
  ],
  sample: { products: 1, skus: 3, title: '玲珑轮胎 205/55R16' },
  sampleError: '',
  shipped: [
    { path: 'bridge-runtime/win32-x64/kimi-webbridge.exe', ok: true, detail: 'ok' },
    { path: 'browser-extension/kimi-browser-extension.zip', ok: true, detail: 'ok' },
  ],
  enabledPlatforms: ['pdd', 'douyin', 'taobao'],
  storeReady: true,
};

const byKey = (items, key) => items.find((one) => one.key === key);

test('全部正常时没有任何不合格项', () => {
  const items = evaluateAppHealth(healthy);
  assert.equal(items.length, 7);
  assert.equal(items.some((one) => one.status === 'fail'), false);
  assert.equal(items.some((one) => one.status === 'warn'), false);
  assert.match(byKey(items, 'app.importer').detail, /1 个商品 \/ 3 个 SKU/);
});

test('开发目录运行只提示不判不合格', () => {
  const items = evaluateAppHealth({ ...healthy, packaged: false });
  assert.equal(byKey(items, 'app.version').status, 'warn');
  assert.match(byKey(items, 'app.version').hint, /安装包/);
});

test('界面文件缺失判不合格', () => {
  const items = evaluateAppHealth({ ...healthy, assetsPresent: false });
  assert.equal(byKey(items, 'app.assets').status, 'fail');
});

test('模板被截断判不合格并点名', () => {
  const items = evaluateAppHealth({
    ...healthy,
    templates: [
      { name: '抖店商品资料模板.xlsx', bytes: TEMPLATE_MIN_BYTES - 1 },
      { name: '抖店商品资料示例.xlsx', bytes: 28563 },
      { name: '商品资料模板.xlsx', bytes: 12362 },
      { name: '淘宝商品资料模板.xlsx', bytes: 9960 },
    ],
  });
  const item = byKey(items, 'app.templates');
  assert.equal(item.status, 'fail');
  assert.match(item.hint, /抖店商品资料模板\.xlsx/);
});

test('示例解析不出来判不合格', () => {
  const items = evaluateAppHealth({ ...healthy, sample: null, sampleError: 'unexpected end of file' });
  const item = byKey(items, 'app.importer');
  assert.equal(item.status, 'fail');
  assert.match(item.detail, /unexpected end of file/);
});

test('随包文件被改动判不合格', () => {
  const items = evaluateAppHealth({
    ...healthy,
    shipped: [
      { path: 'bridge-runtime/win32-x64/kimi-webbridge.exe', ok: true, detail: 'ok' },
      { path: 'browser-extension/kimi-browser-extension.zip', ok: false, detail: 'zip 的 sha256 不匹配' },
    ],
  });
  const item = byKey(items, 'app.shipped');
  assert.equal(item.status, 'fail');
  assert.match(item.detail, /sha256 不匹配/);
});

test('只有一个平台可用只提示', () => {
  const items = evaluateAppHealth({ ...healthy, enabledPlatforms: ['douyin'] });
  assert.equal(byKey(items, 'app.platforms').status, 'warn');
});

test('数据文件打不开判不合格', () => {
  const items = evaluateAppHealth({ ...healthy, storeReady: false });
  assert.equal(byKey(items, 'app.store').status, 'fail');
});

test('校验随包文件：一致通过、被改判错、缺失判错', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-ship-'));
  try {
    const body = Buffer.from('bridge-binary');
    fs.mkdirSync(path.join(root, 'a'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a', 'ok.bin'), body);
    fs.writeFileSync(path.join(root, 'a', 'bad.bin'), Buffer.from('tampered'));
    const files = [
      {
        path: 'a/ok.bin',
        bytes: body.length,
        sha256: crypto.createHash('sha256').update(body).digest('hex'),
      },
      { path: 'a/bad.bin', sha256: crypto.createHash('sha256').update(body).digest('hex') },
      { path: 'a/missing.bin', bytes: 1 },
    ];
    const result = verifyShippedFiles(root, files);
    assert.equal(result[0].ok, true);
    assert.equal(result[1].ok, false);
    assert.match(result[1].detail, /sha256 不匹配/);
    assert.equal(result[2].ok, false);
    assert.match(result[2].detail, /不存在/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
