const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DOUYIN_PROFILE_DEFAULTS,
  validateProfile,
  mergeProfile,
  previewDouyinCategoryMapping,
} = require('../dist-electron/electron/platforms/douyin-profile.js');

test('抖店默认配置通过校验', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  assert.deepEqual(validateProfile(profile).errors, []);
});

test('抖店配置缺少关键节点时报错', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  delete profile.site.nodes.title;
  const result = validateProfile(profile);
  assert.ok(result.errors.some((message) => message.includes('site.nodes 缺关键节点名')));
});

test('抖店配置的必填接口为空时报错', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  profile.endpoints.create = '';
  const result = validateProfile(profile);
  assert.ok(result.errors.some((message) => message.includes('endpoints.create 为空')));
});

test('店铺类目映射数组整体覆盖，避免跨店混用', () => {
  const base = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  base.category.mappings = [{ sourcePath: '轮胎', targetPath: ['A'], plugin: 'tire' }];
  const merged = mergeProfile(base, { category: { mappings: [{ sourcePath: '数据线', targetPath: ['B'] }] } });
  assert.deepEqual(merged.category.mappings, [{ sourcePath: '数据线', targetPath: ['B'] }]);
});

test('重复类目映射和非法插件在加载前被挡住', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  profile.category.mappings = [
    { sourcePath: '轮胎', targetPath: ['A'], plugin: 'tire' },
    { sourcePath: '轮胎', targetPath: ['B'], plugin: 'food' },
  ];
  const errors = validateProfile(profile).errors.join('\n');
  assert.match(errors, /重复 sourcePath/);
  assert.match(errors, /generic \/ tire/);
});

test('映射静态校验与实际类目归一化规则一致', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  profile.category.mappings = [
    { sourcePath: '汽车 ＞ 用品/配件 ＞ 轮胎', targetPath: ['整车及配件', '轮胎'], expectedLeafId: '1000010524' },
    { sourcePath: '汽车>用品>配件>轮胎', targetPath: ['重复'] },
  ];
  const errors = validateProfile(profile).errors.join('\n');
  assert.match(errors, /重复 sourcePath/);
});

test('畸形映射不延迟到页面执行阶段', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  profile.category.mappings = [
    null,
    { sourcePath: '  ', targetPath: ['A'] },
    { sourcePath: '数据线', targetPath: ['3C', ''], expectedLeafId: 1000007177 },
  ];
  const errors = validateProfile(profile).errors.join('\n');
  assert.match(errors, /必须是对象/);
  assert.match(errors, /sourcePath 不能为空/);
  assert.match(errors, /每一段必须是非空字符串/);
  assert.match(errors, /非空数字字符串/);
});

test('映射预览只报告本地命中，不把它说成平台已验证', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  profile.category.pinnedLeafId = '';
  profile.category.mappings = [
    {
      sourcePath: '汽车/用品 > 轮胎',
      targetPath: ['整车及配件', '汽车零配件', '轮胎', '乘用车轮胎'],
      expectedLeafId: '1000010524',
      plugin: 'tire',
    },
  ];
  const result = previewDouyinCategoryMapping(
    profile,
    '汽车／用品>轮胎',
    ['C:/data/douyin/profile.json', 'C:/data/douyin/shops/shop-a.json'],
  );
  assert.deepEqual(result, {
    status: 'mapped',
    sources: ['global', 'shop'],
    errors: [],
    warnings: [],
    mapping: {
      sourcePath: '汽车/用品 > 轮胎',
      targetPath: ['整车及配件', '汽车零配件', '轮胎', '乘用车轮胎'],
      expectedLeafId: '1000010524',
      plugin: 'tire',
    },
  });
});

test('映射预览遇到坏配置或 pinnedLeaf 冲突 fail-closed', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  profile.category.pinnedLeafId = '1000010525';
  profile.category.mappings = [
    { sourcePath: '数据线', targetPath: ['3C', '手机数据线'], expectedLeafId: '1000007177' },
  ];
  const result = previewDouyinCategoryMapping(profile, '数据线', [], ['profile.json 不是合法 JSON']);
  assert.equal(result.status, 'invalid');
  assert.match(result.errors.join('\n'), /不是合法 JSON/);
  assert.match(result.errors.join('\n'), /冲突/);
});

test('未映射来源明确返回 unmapped', () => {
  const profile = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  profile.category.mappings = [];
  const result = previewDouyinCategoryMapping(profile, '未知类目');
  assert.deepEqual(result, { status: 'unmapped', sources: [], errors: [], warnings: [] });
});

test('品牌业务 ID 默认留空，填错格式会被校验拦住', () => {
  const ok = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  assert.equal(ok.attributes.brandValueId, '');
  assert.deepEqual(validateProfile(ok).errors, []);

  const digits = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  digits.attributes.brandValueId = '  400565334  ';
  assert.deepEqual(validateProfile(digits).errors, []);

  const bad = structuredClone(DOUYIN_PROFILE_DEFAULTS);
  bad.attributes.brandValueId = 'Dunlop';
  assert.ok(
    validateProfile(bad).errors.some((message) => message.includes('attributes.brandValueId')),
  );
});
