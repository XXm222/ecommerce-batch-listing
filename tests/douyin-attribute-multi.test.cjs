const test = require('node:test');
const assert = require('node:assert/strict');
const {
  splitAttributeValues,
  matchAttributeOption,
} = require('../dist-electron/electron/platforms/douyin-api-draft.js');

const opts = [
  { value_id: '11', value_name: '朗逸' },
  { value_id: '12', value_name: '速腾' },
  { value_id: '13', value_name: '45%' },
  { value_id: '14', value_name: '91' },
  { value_id: '15', value_name: '92' },
];

test('多值属性按顿号/逗号拆开，空段丢掉', () => {
  assert.deepEqual(splitAttributeValues('朗逸、速腾'), ['朗逸', '速腾']);
  assert.deepEqual(splitAttributeValues('朗逸,速腾，途观'), ['朗逸', '速腾', '途观']);
  assert.deepEqual(splitAttributeValues('  '), []);
  assert.deepEqual(splitAttributeValues('朗逸'), ['朗逸']);
});

test('单个值先精确命中选项', () => {
  assert.deepEqual(matchAttributeOption(opts, '速腾'), { value_id: '12', value_name: '速腾' });
});

test('带单位的选项按去单位归一命中（45 → 45%）', () => {
  assert.deepEqual(matchAttributeOption(opts, '45'), { value_id: '13', value_name: '45%' });
});

test('纯数字只在唯一命中时才算匹配，多个同数不猜', () => {
  const one = [{ value_id: '91', value_name: '91' }];
  assert.deepEqual(matchAttributeOption(one, '91'), { value_id: '91', value_name: '91' });
  const ambiguous = [
    { value_id: '91', value_name: '91 英寸' },
    { value_id: '911', value_name: '91英寸' },
  ];
  assert.equal(matchAttributeOption(ambiguous, '91'), undefined);
  assert.equal(matchAttributeOption(opts, '不存在的值'), undefined);
});

test('多值里每个都能对上才算全部命中（供调用方决定是否批量写）', () => {
  const picked = splitAttributeValues('朗逸、速腾').map((part) => ({
    part,
    hit: matchAttributeOption(opts, part),
  }));
  assert.equal(
    picked.every((one) => one.hit),
    true,
  );
  const broken = splitAttributeValues('朗逸、不存在的值').map((part) => ({
    part,
    hit: matchAttributeOption(opts, part),
  }));
  assert.equal(
    broken.filter((one) => !one.hit).map((one) => one.part).join('、'),
    '不存在的值',
  );
});
