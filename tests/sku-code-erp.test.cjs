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

test('SKU 商品编码选填：留空不报问题，也不拿资料页商品编码顶替', async (t) => {
  const base = await douyinProduct(t);
  if (!base) return;
  assert.equal(base.skus[0].code, '', '示例里这一列是空的，导入后应保持为空');
  const product = {
    ...base,
    skus: [
      { ...base.skus[0], code: '' },
      { ...base.skus[0], options: [{ name: '型号', value: '225/45R17 94W' }], spec: '型号:225/45R17 94W' },
    ].map((sku, index) => ({ ...sku, options: [{ name: '尺寸', value: `第${index + 1}档` }] })),
  };
  assert.deepEqual(
    problems(product, 'douyin').filter((issue) => issue.includes('商品编码')),
    [],
  );
});

test('SKU 商品编码填了但重复，仍按重复报出来', async (t) => {
  const base = await douyinProduct(t);
  if (!base) return;
  const product = {
    ...base,
    skus: [
      { ...base.skus[0], code: 'DL-DUP', options: [{ name: '尺寸', value: '17寸' }], spec: '型号:17寸' },
      { ...base.skus[0], code: 'DL-DUP', options: [{ name: '尺寸', value: '18寸' }], spec: '型号:18寸' },
    ],
  };
  assert.ok(
    problems(product, 'douyin').some((issue) => issue.includes('商品编码重复')),
    `重复编码应被点名，实际：${problems(product, 'douyin').join(' / ')}`,
  );
});
