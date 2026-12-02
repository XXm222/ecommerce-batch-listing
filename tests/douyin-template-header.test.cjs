const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseWorkbook } = require('../dist-electron/electron/importer.js');

const example = path.resolve('resources/templates/抖店商品资料示例.xlsx');

test('抖店模板把 SKU 那一列写成「商家编码（规格编码）」也能导入，且留空不报错', async (t) => {
  if (!fs.existsSync(example)) {
    t.diagnostic('缺少抖店示例文件，跳过');
    return;
  }
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-xlsx-'));
  const products = await parseWorkbook(example, assets);
  assert.ok(products.length >= 1, '至少要解析出一件商品');
  const product = products[0];
  assert.equal(product.templateFormat, '运营模板 v3');
  assert.ok(product.skus.length >= 1);
  for (const sku of product.skus) {
    // 新的表头别名生效：能读到这一列（示例里是空的），不会因为"表头缺失"整份报错
    assert.equal(typeof sku.code, 'string');
    // 示例只有一行规格 → 单规格才按抖店口径兜底成商品编码；多规格留空保持为空，见 tests/sku-code-erp.test.cjs
    assert.equal(sku.code, product.code);
    assert.ok(sku.spec, '规格串不能为空');
  }
});
