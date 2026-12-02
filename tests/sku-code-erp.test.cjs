const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseWorkbook } = require('../dist-electron/electron/importer.js');
const { problems } = require('../dist-electron/src/domain.js');

const example = path.resolve('resources/templates/抖店商品资料示例.xlsx');

async function douyinProduct(t) {
  if (!fs.existsSync(example)) {
    t.diagnostic('缺少抖店示例文件，跳过');
    return null;
  }
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-code-'));
  const [product] = await parseWorkbook(example, assets);
  assert.ok(product, '示例应解析出商品');
  return product;
}

test('多规格商品留空商品编码时点名提醒：不会拿商品编码顶替', async (t) => {
  const base = await douyinProduct(t);
  if (!base) return;
  const product = {
    ...base,
    skus: [
      { ...base.skus[0], spec: '型号:205/55R16 91V', code: '' },
      { ...base.skus[0], spec: '型号:225/45R17 94W', code: '' },
    ],
  };
  const issues = problems(product, 'douyin');
  assert.ok(
    issues.some((issue) => issue.includes('没填商品编码')),
    `应提示多规格缺商家编码，实际：${issues.join(' / ')}`,
  );
  assert.ok(
    issues.some((issue) => issue.includes('不会用商品资料里的商品编码顶替')),
    '提示里要说清不会共用商品编码',
  );
});

test('单规格商品留空商品编码不算问题：执行阶段用商品编码兜底', async (t) => {
  const base = await douyinProduct(t);
  if (!base) return;
  const product = { ...base, skus: [{ ...base.skus[0], code: '' }] };
  assert.deepEqual(
    problems(product, 'douyin').filter((issue) => issue.includes('商品编码')),
    [],
  );
});
