const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../dist-electron/electron/store');
const { CategoryAdaptationStore } = require('../dist-electron/electron/category-adaptation');
const {
  applyCachedCategoryDefaults,
  findMissingOrInvalidAttributes,
  mapCategoryAttributesWithAgent,
} = require('../dist-electron/electron/category-agent-mapper');
const { extractPddCategorySchema } = require('../dist-electron/electron/platforms/pdd-api-draft');
const {
  extractDouyinCategorySchema,
} = require('../dist-electron/electron/platforms/douyin-api-draft');
const { exportCategoryAdaptedTemplate } = require('../dist-electron/electron/workbook-export');
const { importFiles } = require('../dist-electron/electron/importer');

test('extractPddCategorySchema 正确提取必填/单选/多选/文本类目属性并按必填排序', () => {
  const mockTemplate = {
    id: 9001,
    modules: [
      {
        id: 1,
        propertys: [
          {
            id: 101,
            ref_pid: 101,
            name_alias: '选填风格',
            required: false,
            control_type: 1,
            values: {
              content: [
                { vid: 1, value: '简约' },
                { vid: 2, value: '复古' },
              ],
            },
          },
          {
            id: 102,
            ref_pid: 102,
            name_alias: '面料材质',
            required: true,
            control_type: 1,
            values: {
              content: [
                { vid: 11, value: '棉' },
                { vid: 12, value: '涤纶' },
              ],
            },
          },
          {
            id: 103,
            ref_pid: 103,
            name_alias: '适用季节',
            required: true,
            control_type: 2,
            choose_max_num: 2,
            values: {
              content: [
                { vid: 21, value: '春季' },
                { vid: 22, value: '夏季' },
                { vid: 23, value: '秋季' },
              ],
            },
          },
          {
            id: 104,
            ref_pid: 104,
            name_alias: '克重',
            required: true,
            control_type: 0,
            value_unit: 'g',
          },
        ],
      },
    ],
  };

  const specs = extractPddCategorySchema(mockTemplate);
  assert.equal(specs.length, 4);
  assert.equal(specs[0].required, true);
  assert.equal(specs[3].name, '选填风格');
  assert.equal(specs[3].required, false);
  const season = specs.find((s) => s.name === '适用季节');
  assert.equal(season.controlType, 'multi');
  assert.equal(season.maxChoose, 2);
  assert.deepEqual(season.options, ['春季', '夏季', '秋季']);
  const weight = specs.find((s) => s.name === '克重');
  assert.equal(weight.controlType, 'text');
  assert.equal(weight.unit, 'g');
});

test('mapCategoryAttributesWithAgent 严格拦截不在合法枚举内的幻觉值，并支持缓存 0 Token 复用', async () => {
  const specs = [
    { name: '面料材质', required: true, controlType: 'single', options: ['棉', '涤纶', '真丝'] },
    {
      name: '适用季节',
      required: true,
      controlType: 'multi',
      options: ['春季', '夏季', '秋季'],
      maxChoose: 2,
    },
    { name: '版型', required: true, controlType: 'single', options: ['宽松', '修身'] },
  ];
  const product = {
    code: 'M-001',
    title: '夏季纯棉宽松短袖男装T恤',
    category: '男装 > T恤',
    brand: '无品牌',
    material: '',
    audience: '',
    foldable: '',
    skus: [{ spec: '白色 / L', group: '59', single: '69', stock: '100' }],
    attributes: [],
  };

  const missing = findMissingOrInvalidAttributes(product, specs);
  assert.equal(missing.length, 3);

  const mapped = await mapCategoryAttributesWithAgent({
    product,
    categoryPath: '男装 > T恤',
    missingSpecs: missing,
    modelClient: {
      async complete() {
        return {
          message: {
            content: JSON.stringify({
              mappings: {
                面料材质: '棉',
                适用季节: '夏季、春季',
                版型: '超级无敌大码宽松', // 幻觉值：不在 options 白名单内，必须被拦截！
              },
              unresolved: [],
            }),
          },
        };
      },
    },
  });

  assert.equal(mapped.mappings['面料材质'], '棉');
  assert.equal(mapped.mappings['适用季节'], '夏季、春季');
  assert.equal(mapped.mappings['版型'], undefined);
  assert.equal(mapped.unresolved.length, 1);
  assert.equal(mapped.unresolved[0].name, '版型');
  assert.match(mapped.unresolved[0].reason, /合法选项/);

  // 测试缓存复用（0 Token）
  const cachedRes = applyCachedCategoryDefaults(product, specs, {
    面料材质: '棉',
    版型: '宽松',
  });
  assert.deepEqual(cachedRes.applied, { 面料材质: '棉', 版型: '宽松' });
  assert.equal(findMissingOrInvalidAttributes(cachedRes.product, specs).length, 1);
});

test('CategoryAdaptationStore 持久化档案并导出 100% 可重新导入的专属标准 Excel 模板', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-adapt-test-'));
  const assetsDir = path.join(dir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const store = await Store.open(dir);
  try {
    const adaptStore = new CategoryAdaptationStore(store);
    const saved = adaptStore.upsert({
      platform: 'pdd',
      shopId: 'shop-1',
      shopName: '男装一号店',
      categoryPath: '男装 > T恤',
      catId: 12345,
      freightTemplates: ['全国包邮模板', '偏远加价模板'],
      shippingDefault: '48小时内发货',
      properties: [
        { name: '面料材质', required: true, controlType: 'single', options: ['棉', '涤纶'] },
        {
          name: '适用季节',
          required: true,
          controlType: 'multi',
          options: ['春季', '夏季'],
          maxChoose: 2,
        },
      ],
      defaultValues: { 面料材质: '棉', 适用季节: '夏季' },
      source: 'agent',
    });

    assert.equal(adaptStore.list({ platform: 'pdd' }).length, 1);
    const found = adaptStore.find('pdd', 'shop-1', '男装 > T恤');
    assert.equal(found.id, saved.id);

    const baseTemplate = path.join(__dirname, '..', 'resources', 'templates', '商品资料模板.xlsx');
    const xlsxBytes = await exportCategoryAdaptedTemplate(saved, baseTemplate, assetsDir);
    const outFile = path.join(dir, 'adapted-template.xlsx');
    fs.writeFileSync(outFile, xlsxBytes);

    // 验证导出的专属 Excel 可被现有 importFiles 无报错导回
    const parsed = await importFiles([outFile], assetsDir);
    assert.equal(parsed.products.length, 1);
    const reimported = parsed.products[0];
    assert.equal(reimported.category, '男装 > T恤');
    assert.equal(reimported.freight, '全国包邮模板');
    const matAttr = reimported.attributes.find((a) => a.name === '面料材质');
    assert.ok(matAttr);
    assert.equal(matAttr.value, '棉');
    assert.equal(matAttr.required, true);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extractDouyinCategorySchema 正确提取抖店类目必填/单选/多选/文本属性并跳过品牌', () => {
  const mockDySchema = {
    model: {
      category_properties: {
        items: [
          {
            property_id: '1',
            property_name: '品牌',
            required: true,
            options: [{ value_id: 1, value_name: '某品牌' }],
          },
          {
            property_id: '2',
            property_name: '款式',
            required: false,
            options: [{ value_id: 10, value_name: '简约' }],
          },
          {
            property_id: '3',
            property_name: '材质',
            required: true,
            options: [
              { value_id: 20, value_name: '纯棉' },
              { value_id: 21, value_name: '涤纶' },
            ],
          },
          {
            property_id: '4',
            property_name: '适用季节',
            required: true,
            multiple: true,
            options: [
              { value_id: 30, value_name: '春季' },
              { value_id: 31, value_name: '夏季' },
            ],
          },
          {
            property_id: '5',
            property_name: '货号',
            required: true,
            options: [],
          },
        ],
      },
    },
  };
  const specs = extractDouyinCategorySchema(mockDySchema);
  assert.equal(
    specs.some((s) => s.name === '品牌'),
    false,
  );
  assert.equal(specs.length, 4);
  assert.equal(specs[0].required, true);
  assert.equal(specs[3].name, '款式');
  assert.equal(specs.find((s) => s.name === '适用季节').controlType, 'multi');
  assert.equal(specs.find((s) => s.name === '货号').controlType, 'text');
});
