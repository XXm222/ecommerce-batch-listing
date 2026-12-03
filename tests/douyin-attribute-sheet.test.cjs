const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');
const {
  attributeRowsFromSchema,
  attributeSheetWorkbook,
} = require('../dist-electron/electron/douyin-attribute-sheet.js');

const fixture = path.join(__dirname, 'fixtures', 'douyin-tire.schema.json');

test('真实 schema 里 26 个属性项全部转成行，必填与分组照抄', () => {
  const schema = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  const rows = attributeRowsFromSchema(schema);
  assert.equal(rows.length, 26);
  assert.equal(new Set(rows.map((row) => row.name)).size, 26);

  const model = rows.find((row) => row.name === '型号');
  assert.ok(model, '应包含「型号」');
  assert.equal(model.required, true);
  assert.equal(model.group, '重要属性');
  assert.ok(model.hint.length > 0, '每行都要有填写说明');
  assert.match(model.hint, /最多填写100个字|下拉|文本/);

  const brand = rows.find((row) => row.name === '品牌');
  if (brand) assert.match(brand.hint, /下拉|联想|文本/);
});

test('分组与顺序按后台给的原样，不做重排', () => {
  const schema = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  const rows = attributeRowsFromSchema(schema);
  const groups = rows.map((row) => row.group);
  const firstOther = groups.indexOf('其他属性');
  const lastImportant = groups.lastIndexOf('重要属性');
  assert.ok(firstOther === -1 || lastImportant < firstOther, '重要属性应排在其他属性之前');
});

test('空 schema 或畸形输入不抛错，返回空数组', () => {
  assert.deepEqual(attributeRowsFromSchema(null), []);
  assert.deepEqual(attributeRowsFromSchema({}), []);
  assert.deepEqual(attributeRowsFromSchema({ data: { model: { category_properties: { items: [] } } } }), []);
  assert.deepEqual(
    attributeRowsFromSchema({ data: { model: { category_properties: { items: [{ label: '' }] } } } }),
    [],
  );
});

test('导出的 xlsx 能被解析，表头与属性名齐全', async () => {
  const schema = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  const rows = attributeRowsFromSchema(schema);
  const buffer = await attributeSheetWorkbook(rows, '整车及配件 > 汽车零配件 > 轮胎 > 乘用车轮胎');

  const zip = await JSZip.loadAsync(buffer);
  const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(sheet, /属性名称/);
  assert.match(sheet, /填写值/);
  assert.match(sheet, /后台必填/);
  assert.match(sheet, /填写说明/);
  assert.match(sheet, /乘用车轮胎/);
  for (const name of ['型号', '品牌', '产地']) {
    assert.ok(sheet.includes(name), `工作表应包含属性「${name}」`);
  }
  // 行数 = 2 行表头 + 属性行
  assert.equal((sheet.match(/<row /g) || []).length, rows.length + 2);
});
