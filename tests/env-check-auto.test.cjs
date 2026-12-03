'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { shouldAutoCheck } = require(path.join(__dirname, '..', 'dist-electron', 'electron', 'env-check.js'));

test('首次安装：没有记录就跑', () => {
  assert.equal(shouldAutoCheck('', '0.2.5'), true);
});

test('同版本不重复打扰', () => {
  assert.equal(shouldAutoCheck('0.2.5', '0.2.5'), false);
});

test('升级后重跑一次', () => {
  assert.equal(shouldAutoCheck('0.2.4', '0.2.5'), true);
});

test('降级也算变化', () => {
  assert.equal(shouldAutoCheck('0.3.0', '0.2.5'), true);
});

test('拿不到当前版本就不跑', () => {
  assert.equal(shouldAutoCheck('', ''), false);
});

test('记录里有空格也按变化处理', () => {
  assert.equal(shouldAutoCheck('  ', '0.2.5'), true);
});
