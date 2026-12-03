const { test } = require('node:test');
const assert = require('node:assert/strict');
const { attributesFromSchema, ATTRIBUTE_LIMIT } = require('../dist-electron/electron/douyin-collector.js');

const item = (id, label, group, required = false) => ({
  id,
  label,
  required,
  additions: { prop_group: { code: group } },
});

test('属性值从 category_properties.value 取，按属性 id 对上名字', () => {
  const data = {
    model: {
      category_properties: {
        items: [
          item('1493', '型号', 'important', true),
          item('1880', '产地', 'other'),
          item('9999', '没填的', 'other'),
        ],
        value: {
          1493: [{ value_id: '', value_name: '215/55R17' }],
          1880: [{ value_id: '13850', value_name: '中国大陆' }],
        },
      },
    },
  };
  assert.deepEqual(attributesFromSchema(data), [
    { name: '型号', value: '215/55R17', required: true },
    { name: '产地', value: '中国大陆', required: false },
  ]);
});

test('多值属性用顿号连起来，空值不写', () => {
  const data = {
    model: {
      category_properties: {
        items: [item('1', '适配车型', 'other', true)],
        value: { 1: [{ value_name: '朗逸' }, { value_name: '  ' }, { value_name: '速腾' }] },
      },
    },
  };
  assert.deepEqual(attributesFromSchema(data), [{ name: '适配车型', value: '朗逸、速腾', required: true }]);
});

test('重要属性排在前面，超出模板行数截断', () => {
  const items = Array.from({ length: ATTRIBUTE_LIMIT + 5 }, (_, i) => item(String(i), `属性${i}`, 'other'));
  items.push(item('imp', '重要', 'important'));
  const value = {};
  for (const it of items) value[it.id] = [{ value_name: `v-${it.label}` }];
  const rows = attributesFromSchema({ model: { category_properties: { items, value } } });
  assert.equal(rows.length, ATTRIBUTE_LIMIT);
  assert.equal(rows[0].name, '重要');
});

test('同名字段只留一行，后面有值能补进来', () => {
  const data = {
    model: {
      category_properties: {
        items: [item('1', '生产企业名称', 'other'), item('2', '生产企业名称', 'other', true)],
        value: { 2: [{ value_name: '住友橡胶（常熟）有限公司' }] },
      },
    },
  };
  assert.deepEqual(attributesFromSchema(data), [
    { name: '生产企业名称', value: '住友橡胶（常熟）有限公司', required: true },
  ]);
});

test('结构缺失时返回空数组，不抛错', () => {
  assert.deepEqual(attributesFromSchema(null), []);
  assert.deepEqual(attributesFromSchema({}), []);
  assert.deepEqual(attributesFromSchema({ model: { category_properties: { items: [] } } }), []);
});
