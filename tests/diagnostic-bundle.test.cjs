const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildSanitizedDiagnosticBundle,
  sanitizeDiagnosticText,
  uploadDiagnosticBundle,
  validateDiagnosticUploadUrl,
} = require('../dist-electron/electron/diagnostic-bundle');

test('buildSanitizedDiagnosticBundle 严格白名单脱敏：绝不泄露密钥、Cookie、手机号、邮箱与带参链接', () => {
  const bundle = buildSanitizedDiagnosticBundle({
    appVersion: '0.2.2',
    platform: 'pdd',
    task: {
      error: {
        code: 'unsupported_category_spec',
        message: '请求失败',
        recovery: 'manual',
        details: {
          raw: 'key=sk-secret1234567890 cookie=PASS_ID=abc123456 联系13812345678 test@example.com https://mms.pinduoduo.com/api?token=xyz999 Bearer eyJhbGciOiJIUzI1NiJ9.payload',
        },
      },
      checkpoint: { step: 'basic', at: '2026-12-25T00:00:00Z' },
      productSnapshot: {
        category: '男装 > T恤',
        skus: [{ spec: '黑色 / XL', group: '99', single: '119', stock: '50' }],
      },
    },
    catId: 8888,
    propertySpecs: [
      { name: '面料材质', required: true, controlType: 'single', options: ['棉', '涤纶'] },
    ],
    userNote: '我的密钥 AIzaSyD1234567890abc 手机号 13900001111 遇到新尺码表',
  });

  const serialized = JSON.stringify(bundle);
  assert.equal(bundle.schemaVersion, 1);
  assert.equal(bundle.platform, 'pdd');
  assert.equal(bundle.categoryPath, '男装 > T恤');
  assert.equal(bundle.skuDimensionCount, 2);
  assert.equal(bundle.propertySpecs.length, 1);

  assert.doesNotMatch(serialized, /sk-secret1234567890/);
  assert.doesNotMatch(serialized, /AIzaSyD1234567890abc/);
  assert.doesNotMatch(serialized, /13812345678/);
  assert.doesNotMatch(serialized, /13900001111/);
  assert.doesNotMatch(serialized, /test@example\.com/);
  assert.doesNotMatch(serialized, /token=xyz999/);
  assert.doesNotMatch(serialized, /PASS_ID=abc123456/);
  assert.doesNotMatch(serialized, /eyJhbGciOiJIUzI1NiJ9/);
  assert.match(bundle.sanitizedMessage, /\[REDACTED_KEY\]/);
  assert.match(bundle.sanitizedMessage, /\[REDACTED_PHONE\]/);
  assert.match(bundle.sanitizedMessage, /\[REDACTED_EMAIL\]/);
  assert.match(bundle.sanitizedMessage, /\[REDACTED_URL\]/);
});

test('uploadDiagnosticBundle 校验 HTTPS 上报地址、解析回执并妥善处理异常', async () => {
  assert.throws(() => validateDiagnosticUploadUrl('http://example.com/upload'), /HTTPS/);
  assert.equal(
    validateDiagnosticUploadUrl('http://127.0.0.1:8787/diag'),
    'http://127.0.0.1:8787/diag',
  );

  const bundle = buildSanitizedDiagnosticBundle({
    appVersion: '0.2.2',
    platform: 'pdd',
    categoryPath: '家居百货 > 收纳盒',
  });

  let capturedBody = '';
  const okRes = await uploadDiagnosticBundle(bundle, 'https://diag.example.com/v1/report', {
    fetch: async (url, init) => {
      assert.equal(url, 'https://diag.example.com/v1/report');
      assert.equal(init.method, 'POST');
      capturedBody = init.body;
      return {
        ok: true,
        status: 200,
        async json() {
          return { receiptId: 'DIAG-2026-001' };
        },
      };
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.receiptId, 'DIAG-2026-001');
  assert.match(okRes.message, /DIAG-2026-001/);
  assert.equal(JSON.parse(capturedBody).categoryPath, '家居百货 > 收纳盒');

  await assert.rejects(
    () =>
      uploadDiagnosticBundle(bundle, 'https://diag.example.com/v1/report', {
        fetch: async () => ({ ok: false, status: 502 }),
      }),
    /HTTP 502/,
  );

  // sanitizeDiagnosticText 基础测试
  assert.equal(sanitizeDiagnosticText('普通文本 123'), '普通文本 123');
});
