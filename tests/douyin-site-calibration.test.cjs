const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// 在内存编译当前源码，不写入 dist-electron。
const source = fs.readFileSync(
  path.join(__dirname, '../electron/platforms/douyin-site-save.ts'),
  'utf8',
);
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const mod = { exports: {} };
vm.runInThisContext(`(function(require, module, exports) { ${js}\n})`)(require, mod, mod.exports);
const { runSiteSave } = mod.exports;

function fixture(options = {}) {
  const logs = [];
  let saved = 0,
    uploaded = 0;
  const profile = {
    identity: { origin: 'https://example.test' },
    images: { maxMain: 5 },
    site: {
      createPath: '/create',
      maxSteps: 1,
      extraNodes: options.allow || [],
      nodes: {
        title: 'title',
        pic: 'pic',
        props: 'category_properties',
        measure: 'measure',
        freight: 'freight',
        description: 'description',
        spec: 'spec',
        sku: 'sku',
      },
      dom: {
        titleInput: 'input',
        imageInput: 'file',
        saveButtonText: 'save',
        checkButtonText: 'check',
      },
      detail: { enabled: true, max: 50, tabText: 'detail', buttonText: 'upload' },
      timeouts: { navigate: 1, category: 1, step: 1, save: 1 },
    },
  };
  const bridge = {
    async navigate() {},
    async upload() {},
    async uploadMany() {
      uploaded++;
      if (options.uploadFail) throw Error('upload failed');
    },
    async wait(fn, _ms, message) {
      if (!(await fn())) throw Error(message);
    },
    async eval(script) {
      if (script.includes("via: 'node'")) return { ok: true, via: 'node' };
      if (script.includes('disableCategory')) return { usable: true, state: 'selected' };
      if (script.includes('category_leaf_id ||')) return !options.categoryMismatch;
      if (script.includes('const hit = [], miss = []') && script.includes("'title'"))
        return { ok: true, hit: [], miss: options.missing ? [options.missing] : [] };
      if (script.includes('const hit = [], miss = []'))
        return { hit: [], miss: options.extraMissing || [] };
      if (script.includes('dy-detail-input')) return { ok: true };
      if (script.includes('商详图片') && script.includes('return -1'))
        return options.uploadFail ? 0 : -1;
      if (script.includes('const cap = []')) {
        saved++;
        return { ok: true, pid: '123' };
      }
      return true;
    },
  };
  const input = {
    bridge,
    profile,
    seedImagePath: 'seed.png',
    model: {
      title: { value: 'test' },
      ...(options.categoryMismatch
        ? { goods_category: { value: { category_leaf_id: '42' } } }
        : {}),
    },
    imageUrls: ['image'],
    properties: {},
    log: (s) => logs.push(s),
    ...options.input,
  };
  return { input, logs, state: () => ({ saved, uploaded }) };
}

test('可选字段缺失只记录诊断', async () => {
  const f = fixture({ extraMissing: ['optional_sale'], input: { sale: { optional_sale: 1 } } });
  await runSiteSave(f.input);
  assert.equal(f.state().saved, 1);
  assert.ok(f.logs.some((s) => s.includes('可选字段') && s.includes('节点不存在')));
});

test('明确配置的白名单字段缺失阻断', async () => {
  const f = fixture({
    allow: ['service'],
    extraMissing: ['service'],
    input: { fields: { service: 1 } },
  });
  await assert.rejects(runSiteSave(f.input), /service 节点不存在/);
  assert.equal(f.state().saved, 0);
});

test('详情计数不可读且无平台上传回执时阻断', async () => {
  const f = fixture({ input: { detailFiles: ['detail.png'] } });
  await assert.rejects(runSiteSave(f.input), /计数读不到.*文件选择不等于上传回执/);
  assert.equal(f.state().saved, 0);
});

test('详情上传失败仍阻断', async () => {
  const f = fixture({ uploadFail: true, input: { detailFiles: ['detail.png'] } });
  await assert.rejects(runSiteSave(f.input), /商详图片上传失败/);
  assert.equal(f.state().saved, 0);
});

test('目标类目不一致阻断', async () => {
  const f = fixture({ categoryMismatch: true });
  await assert.rejects(runSiteSave(f.input), /类目不是目标叶子/);
  assert.equal(f.state().saved, 0);
});

for (const missing of ['title', 'pic', 'title:throw', 'pic:throw'])
  test(`关键节点 ${missing} 写入失败阻断`, async () => {
    const f = fixture({ missing });
    await assert.rejects(
      runSiteSave(f.input),
      missing.endsWith(':throw') ? /setValue 抛错/ : /节点不存在/,
    );
    assert.equal(f.state().saved, 0);
  });
