const test = require('node:test');
const assert = require('node:assert/strict');

const {
  fabricatedShopId,
  compareShopIdentity,
} = require('../dist-electron/electron/sandbox-live.js');

test('反向验证用的假编号一定与真实编号不同', () => {
  assert.equal(fabricatedShopId('216893465'), '216893465-negative');
  assert.notEqual(fabricatedShopId('216893465'), '216893465');
  assert.equal(fabricatedShopId(null), '0');
  assert.equal(fabricatedShopId(''), '0');
});

test('假编号核对必须被判成串店（否则防护形同虚设）', () => {
  const verdict = compareShopIdentity('216893465', fabricatedShopId('216893465'));
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /疑似串店/);
});

test('真实编号核对仍然通过（不能为了反向验证把正路堵死）', () => {
  assert.equal(compareShopIdentity('216893465', '216893465').ok, true);
});
