const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveTimingStep } = require('../dist-electron/electron/task-runner.js');

test('显式阶段名优先', () => {
  assert.equal(resolveTimingStep('保存草稿', 'save'), 'save');
  assert.equal(resolveTimingStep('form', 'skus'), 'skus');
});

test('适配器省略第三个参数时用名字兜底', () => {
  for (const step of [
    'connect',
    'login',
    'resources',
    'form',
    'basic',
    'skus',
    'services',
    'images',
    'pre_save',
    'save',
    'saved_fields',
    'draft_list',
  ]) {
    assert.equal(resolveTimingStep(step), step, `${step} 应被识别为阶段`);
  }
});

test('中文说明不是阶段名，不带阶段', () => {
  assert.equal(resolveTimingStep('连接浏览器'), undefined);
  assert.equal(resolveTimingStep('selectCategory'), undefined);
  assert.equal(resolveTimingStep(undefined), undefined);
  assert.equal(resolveTimingStep(null), undefined);
});
