const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseDouyinQuantity } = require('../dist-electron/electron/platforms/douyin-api-draft.js');

test('金额/库存只接受纯数字，负号与混串直接报错', () => {
  assert.equal(parseDouyinQuantity('199', '价格'), 199);
  assert.equal(parseDouyinQuantity('¥1,234.50', '价格'), 1234.5);
  assert.equal(parseDouyinQuantity(' 88 ', '库存'), 88);
  assert.ok(Number.isNaN(parseDouyinQuantity('', '价格')), '空串返回 NaN，由调用方决定留空还是报错');
  assert.ok(Number.isNaN(parseDouyinQuantity('   ', '库存')));
  for (const bad of ['-12', '1abc2', '12.3.4', '12元', '+5', '1e3', '．5'])
    assert.throws(() => parseDouyinQuantity(bad, '价格'), /不合法/, `应当拒绝 ${bad}`);
});
