const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeCategoryText,
  splitCategoryPath,
  categoryLeaf,
  pickUniqueCategoryItem,
  reachedLeaf,
  resolveCategoryMapping,
} = require('../dist-electron/electron/platforms/douyin-category');

const item = (text, extra = {}) => ({
  text,
  level: extra.level ?? 0,
  hasChildren: Boolean(extra.hasChildren),
  point: extra.point || { x: 10, y: 20 },
  ...(extra.disabled ? { disabled: true } : {}),
});

test('类目文本归一化：全角空格、全角分隔符、空白都不影响比较', () => {
  assert.equal(normalizeCategoryText(' 汽车 ＞ 用品/配件 >　轮胎 '), '汽车>用品>配件>轮胎');
  assert.equal(normalizeCategoryText('汽车>用品'), '汽车>用品');
  assert.equal(normalizeCategoryText(''), '');
  assert.equal(normalizeCategoryText(undefined), '');
});

test('路径拆分与取叶子', () => {
  assert.deepEqual(splitCategoryPath('汽车/用品/配件 > 汽车零配件 > 轮胎'), [
    '汽车', '用品', '配件', '汽车零配件', '轮胎',
  ]);
  assert.equal(categoryLeaf('汽车>用品>轮胎'), '轮胎');
  assert.equal(categoryLeaf(''), '');
});

test('同一层整串相等才算命中，不做包含匹配', () => {
  const pick = pickUniqueCategoryItem([item('轮胎'), item('轮胎配件'), item('其他')], '轮胎');
  assert.equal(pick.ok, true);
  assert.equal(pick.item.text, '轮胎');
});

test('同一层出现两个同名项时拒绝自动选择', () => {
  const pick = pickUniqueCategoryItem([item('其他'), item('其他')], '其他');
  assert.equal(pick.ok, false);
  assert.equal(pick.reason, 'many');
  assert.deepEqual(pick.candidates, ['其他', '其他']);
});

test('禁用项不会被选中，而是报 disabled', () => {
  const pick = pickUniqueCategoryItem([item('高级定制', { disabled: true })], '高级定制');
  assert.equal(pick.ok, false);
  assert.equal(pick.reason, 'disabled');
});

test('没有匹配项时返回 none，交给上层等待而不是乱点', () => {
  const pick = pickUniqueCategoryItem([item('轮胎')], '轮毂');
  assert.equal(pick.ok, false);
  assert.equal(pick.reason, 'none');
});

test('只有叶子（无子级）才算选到目标', () => {
  assert.equal(reachedLeaf([item('轮胎', { hasChildren: false })], '轮胎'), true);
  assert.equal(reachedLeaf([item('轮胎', { hasChildren: true })], '轮胎'), false);
});

test('类目映射按完整规范化路径精确匹配', () => {
  const mapping = resolveCategoryMapping('汽车 ＞ 用品/配件 > 轮胎', [{
    sourcePath: '汽车>用品>配件>轮胎',
    targetPath: ['整车及配件', '汽车零配件', '轮胎', '乘用车轮胎'],
    expectedLeafId: '1000010524', plugin: 'tire',
  }]);
  assert.equal(mapping.ok, true);
  assert.equal(mapping.mapping.plugin, 'tire');
});

test('真实 3C 数据线路径映射到 generic 叶子', () => {
  const mapping = resolveCategoryMapping('3C数码及配件 > 手机及配件 > 手机数据线', [{
    sourcePath: '3C数码及配件 > 手机及配件 > 手机数据线',
    targetPath: ['3C数码及配件', '手机及配件', '手机数据线'],
    expectedLeafId: '1000007177', plugin: 'generic',
  }]);
  assert.equal(mapping.ok, true);
  assert.equal(mapping.mapping.plugin, 'generic');
  assert.equal(mapping.mapping.expectedLeafId, '1000007177');
  assert.deepEqual(mapping.mapping.targetPath, ['3C数码及配件', '手机及配件', '手机数据线']);
});

test('类目映射重复时拒绝猜第一条', () => {
  const mapping = resolveCategoryMapping('轮胎', [
    { sourcePath: '轮胎', targetPath: ['A'] },
    { sourcePath: '轮胎', targetPath: ['B'] },
  ]);
  assert.equal(mapping.ok, false);
  assert.equal(mapping.reason, 'many');
});
