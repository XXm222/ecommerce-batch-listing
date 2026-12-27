const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BUILTIN_AI_IMAGE_PROMPT_PRESETS,
  renderAiImagePromptPreset,
  loadCustomAiPromptPresets,
  saveCustomAiPromptPreset,
  deleteCustomAiPromptPreset,
  loadCustomAiSuitePresets,
  saveCustomAiSuitePreset,
  deleteCustomAiSuitePreset,
} = require('../dist-electron/src/ai-image-prompt-presets');

test('内置 10 套精选电商提示词模板 ID 唯一且不含第三方竞品品牌硬编码', () => {
  assert.equal(BUILTIN_AI_IMAGE_PROMPT_PRESETS.length, 10);
  const ids = new Set(BUILTIN_AI_IMAGE_PROMPT_PRESETS.map((p) => p.id));
  assert.equal(ids.size, 10);
  for (const preset of BUILTIN_AI_IMAGE_PROMPT_PRESETS) {
    assert.ok(preset.name.trim().length > 0);
    assert.ok(preset.prompt.includes('{{product}}'));
    assert.doesNotMatch(preset.prompt, /KFC|Pepsi|Puma|La Roche-Posay|Cadbury/i);
  }
});

test('renderAiImagePromptPreset 正确替换商品名称与卖点占位符', () => {
  const tpl = BUILTIN_AI_IMAGE_PROMPT_PRESETS.find((p) => p.id === 'ecom_selling_infographic');
  const rendered = renderAiImagePromptPreset(tpl.prompt, {
    productName: '防风连帽男士夹克',
    sellingPoints: '三防科技面料、立体剪裁、透气不闷热',
  });
  assert.ok(rendered.includes('防风连帽男士夹克'));
  assert.ok(rendered.includes('三防科技面料、立体剪裁、透气不闷热'));
  assert.equal(rendered.includes('{{product}}'), false);
  assert.equal(rendered.includes('{{sellingPoints}}'), false);
});

test('自定义提示词模板支持保存、去重覆盖与删除持久化', () => {
  const map = new Map();
  const mockStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
  };

  assert.deepEqual(loadCustomAiPromptPresets(mockStorage), []);
  const afterAdd = saveCustomAiPromptPreset(
    { name: '男装夹克棚拍', prompt: '保留原图{{product}}版型，浅灰棚拍' },
    mockStorage,
  );
  assert.equal(afterAdd.length, 1);
  assert.equal(afterAdd[0].name, '男装夹克棚拍');
  assert.equal(afterAdd[0].builtin, false);

  const afterDel = deleteCustomAiPromptPreset(afterAdd[0].id, mockStorage);
  assert.equal(afterDel.length, 0);
  assert.deepEqual(loadCustomAiPromptPresets(mockStorage), []);

  const suites = saveCustomAiSuitePreset(
    {
      name: '男装爆款套图',
      desc: '首图+轮播+详情',
      visualTone: '暖灰柔光',
      slots: [{ group: 'main', role: '首图', aspectRatio: '1:1', prompt: '保留{{product}}' }],
    },
    mockStorage,
  );
  assert.equal(suites.length, 1);
  assert.equal(loadCustomAiSuitePresets(mockStorage).length, 1);
  assert.equal(deleteCustomAiSuitePreset(suites[0].id, mockStorage).length, 0);
});
