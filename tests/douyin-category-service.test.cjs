const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const dist = path.join(__dirname, '..', 'dist-electron', 'electron', 'douyin-category-service.js');

test('抖店类目：两种返回形状都能解析', async () => {
  const { normalizeDouyinCategoryRows } = require(dist);
  const flat = normalizeDouyinCategoryRows({
    code: 0,
    data: [
      { category_id: '1000007248', category_name: '整车及配件', is_leaf: false, enable: 1 },
      { category_id: '1000007020', category_name: '3C数码及配件', is_leaf: false },
    ],
  });
  assert.deepEqual(flat, [
    { id: 1000007248, name: '整车及配件', leaf: false },
    { id: 1000007020, name: '3C数码及配件', leaf: false },
  ]);

  const nested = normalizeDouyinCategoryRows({
    data: { list: [{ cid: 1000010524, cname: '乘用车轮胎', is_leaf: 1 }] },
  });
  assert.deepEqual(nested, [{ id: 1000010524, name: '乘用车轮胎', leaf: true }]);
});

test('抖店类目：未开通（enable=0）、非法 id、重名重复都被丢掉', async () => {
  const { normalizeDouyinCategoryRows } = require(dist);
  const rows = normalizeDouyinCategoryRows([
    { category_id: '1', category_name: '没开通', enable: 0 },
    { category_id: '0', category_name: '零号' },
    { category_id: 'abc', category_name: '非数字' },
    { category_id: '2', category_name: '' },
    { category_id: '3', category_name: '正常' },
    { category_id: '3', category_name: '重复' },
  ]);
  assert.deepEqual(rows, [{ id: 3, name: '正常', leaf: false }]);
});

test('抖店类目：已知父子关系能拼出路径', async () => {
  const { buildPath } = require(dist);
  const names = new Map([
    [1000007248, '整车及配件'],
    [1000007251, '汽车零配件'],
    [1000007304, '轮胎'],
    [1000010524, '乘用车轮胎'],
  ]);
  const parents = new Map([
    [1000007248, null],
    [1000007251, 1000007248],
    [1000007304, 1000007251],
    [1000010524, 1000007304],
  ]);
  assert.deepEqual(buildPath(1000010524, names, parents), [
    1000007248,
    1000007251,
    1000007304,
    1000010524,
  ]);
  assert.deepEqual(buildPath(424242, names, parents), []);
});

test('抖店类目：链路断掉（缺名字）就不给路径，不编造', async () => {
  const { buildPath } = require(dist);
  const names = new Map([[2, '子类目']]);
  const parents = new Map([
    [1, null],
    [2, 1],
  ]);
  assert.deepEqual(buildPath(2, names, parents), []);
});
