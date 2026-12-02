const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DOUYIN_PROFILE_DEFAULTS,
  loadDouyinProfile,
  previewDouyinCategoryMapping,
  validateProfile,
} = require('../dist-electron/electron/platforms/douyin-profile.js');
const { resolveCategoryMapping } = require('../dist-electron/electron/platforms/douyin-category.js');
const { getDouyinCategoryPlugin } = require('../dist-electron/electron/platforms/douyin-category-plugin.js');
const { buildDouyinCapabilities } = require('../dist-electron/electron/platforms/douyin-capabilities.js');
const { DouyinApiDraft } = require('../dist-electron/electron/platforms/douyin-api-draft.js');

const cableSchema = require('./fixtures/douyin-3c-cable.schema.json');
const cableSource = '电子配件 > 数据线';
const cableTarget = ['3C数码及配件', '手机及配件', '手机数据线'];

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function tempProfiles(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'douyin-3c-profile-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function profilePatch(targetPath, plugin = 'generic', expectedLeafId = '1000007177') {
  return {
    category: {
      mappings: [{ sourcePath: cableSource, targetPath, expectedLeafId, plugin }],
    },
  };
}

test('店铺级 3C 映射覆盖全局轮胎映射，并贯通 generic 与真实 schema 能力', (t) => {
  const directory = tempProfiles(t);
  writeJson(path.join(directory, 'douyin', 'profile.json'), {
    category: {
      mappings: [{
        sourcePath: cableSource,
        targetPath: ['整车及配件', '汽车零配件', '轮胎', '乘用车轮胎'],
        expectedLeafId: '1000010524',
        plugin: 'tire',
      }],
    },
  });
  writeJson(
    path.join(directory, 'douyin', 'shops', 'shop-3c.json'),
    profilePatch(cableTarget),
  );

  const loaded = loadDouyinProfile(directory, 'shop-3c');
  assert.deepEqual(validateProfile(loaded.profile).errors, []);
  assert.equal(loaded.profile.category.mappings.length, 1);
  const preview = previewDouyinCategoryMapping(loaded.profile, cableSource, loaded.sources, loaded.warnings);
  assert.equal(preview.status, 'mapped');
  assert.deepEqual(preview.mapping.targetPath, cableTarget);
  assert.equal(preview.mapping.expectedLeafId, '1000007177');
  assert.equal(preview.mapping.plugin, 'generic');

  const mapping = resolveCategoryMapping(cableSource, loaded.profile.category.mappings);
  assert.equal(mapping.ok, true);
  const plugin = getDouyinCategoryPlugin(mapping.mapping.plugin);
  assert.equal(plugin.id, 'generic');
  assert.deepEqual(
    plugin.deriveAttributes({
      product: { title: '轮胎规格 225/45R18 的数据线', skus: [{ spec: '225/45R18' }] },
      profile: loaded.profile,
    }),
    {},
  );

  const caps = buildDouyinCapabilities({
    shopId: cableSchema.context.shop_id,
    leafId: '1000007177',
    schema: cableSchema,
    profile: loaded.profile,
  });
  const brand = caps.attributes.find((item) => item.name === '品牌');
  assert.equal(brand.required, true);
  assert.equal(brand.options.length, 0);
  assert.equal(caps.installation, 'unknown');
  assert.equal(caps.attributes.some((item) => /轮胎|负荷指数|速度级别/.test(item.name)), false);
});

test('不同店铺 3C 映射和品牌预检不串用，空候选一律 fail-closed', (t) => {
  const directory = tempProfiles(t);
  writeJson(path.join(directory, 'douyin', 'profile.json'), profilePatch(['全局', '错误类目'], 'tire', '999'));
  writeJson(path.join(directory, 'douyin', 'shops', 'shop-a.json'), profilePatch(cableTarget));
  writeJson(path.join(directory, 'douyin', 'shops', 'shop-b.json'), profilePatch(['3C数码及配件', '手机及配件', '蓝牙耳机'], 'generic', '1000007188'));

  const a = loadDouyinProfile(directory, 'shop-a');
  const b = loadDouyinProfile(directory, 'shop-b');
  const aAgain = loadDouyinProfile(directory, 'shop-a');
  assert.deepEqual(a.profile.category.mappings[0].targetPath, cableTarget);
  assert.equal(a.profile.category.mappings[0].expectedLeafId, '1000007177');
  assert.deepEqual(b.profile.category.mappings[0].targetPath, ['3C数码及配件', '手机及配件', '蓝牙耳机']);
  assert.equal(b.profile.category.mappings[0].expectedLeafId, '1000007188');
  assert.deepEqual(aAgain.profile.category.mappings[0].targetPath, cableTarget);

  const api = new DouyinApiDraft({}, directory, async () => {});
  assert.throws(
    () => api.buildProperties(cableSchema, {}, a.profile, ''),
    /要求填写商品品牌/,
  );
  assert.throws(
    () => api.buildProperties(cableSchema, {}, a.profile, '任意品牌'),
    /当前 schema 未返回有效候选/,
  );
  assert.notEqual(DOUYIN_PROFILE_DEFAULTS.category.mappings[0]?.expectedLeafId, '1000007177');
});
