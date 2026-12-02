const test = require('node:test');
const assert = require('node:assert');
const { planSidecar } = require('../dist-electron/electron/sidecar-images.js');

test('侧车图片：主图/详情/规格图按命名归类，数字排序，不认识的文件单独列出', () => {
  const plan = planSidecar([
    'main-2.jpg','main-1.jpg','detail-10.jpg','detail-2.png','sku-3633125.jpg','sku-ABC_9.webp','封面.jpg','readme.txt',
  ]);
  assert.deepEqual(plan.main, ['main-1.jpg','main-2.jpg']);
  assert.deepEqual(plan.detail, ['detail-2.png','detail-10.jpg']);
  assert.equal(plan.skus.get('3633125'), 'sku-3633125.jpg');
  assert.equal(plan.skus.get('ABC_9'), 'sku-ABC_9.webp');
  assert.deepEqual(plan.ignored, ['封面.jpg']);
});

test('侧车图片：中文命名同样识别，非图片文件忽略', () => {
  const plan = planSidecar(['主图1.jpg','主图2.jpg','详情-1.png','规格图-3633125.jpg','说明.docx']);
  assert.deepEqual(plan.main, ['主图1.jpg','主图2.jpg']);
  assert.deepEqual(plan.detail, ['详情-1.png']);
  assert.equal(plan.skus.get('3633125'), '规格图-3633125.jpg');
  assert.deepEqual(plan.ignored, []);
});
