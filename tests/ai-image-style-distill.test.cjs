const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseDistilledStyleReply,
  distillStyleFromImage,
  parseDistilledSuiteReply,
  distillProductSuiteFromImages,
  buildDualReferencePrompt,
  resolveGeminiVisionModel,
} = require('../dist-electron/electron/ai-image-style-distill');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('parseDistilledStyleReply 执行结构化证据提取、主体泄漏清洗与空洞词过滤', () => {
  const parsed = parseDistilledStyleReply(
    '```json\n' +
      JSON.stringify({
        name: '奶油洞石棚拍',
        desc: '暖调奶油光影与洞石台面，呈现极致高级感',
        visualAnchors: ['某品牌香水瓶居中占画面75%', '正面平视，四周留白20%'],
        lighting: '左侧45度柔和自然光，底部柔和接触阴影，8K masterpiece',
        backdrop: '浅米色洞石台面搭配虚化绿叶，无某品牌香水瓶杂物',
        palette: ['奶油白', '浅暖灰'],
        layoutZone: '顶部预留15%干净留白区',
        strippedEntities: ['某品牌香水瓶', '某品牌'],
      }) +
      '\n```',
    'detail',
  );
  assert.equal(parsed.slotKind, 'detail');
  assert.equal(parsed.tag, '详情模板');
  // 主体泄漏词与空洞堆砌词应被清洗
  assert.equal(parsed.prompt.includes('某品牌香水瓶'), false);
  assert.equal(/masterpiece|8K|极致高级感/i.test(parsed.prompt), false);
  assert.ok(parsed.prompt.includes('构图锚点'));
  assert.ok(parsed.prompt.includes('3:4竖版电商详情页'));
  assert.ok(parsed.prompt.includes('{{product}}'));
  assert.ok(parsed.prompt.includes('{{sellingPoints}}'));

  // auto 自动识别模式：按模型 recommendedSlotKind 自动归入对应池子
  const autoParsed = parseDistilledStyleReply(
    JSON.stringify({
      recommendedSlotKind: 'carousel',
      name: '四宫格多场景轮播',
      visualAnchors: ['2x2四宫格居中展示目标商品'],
      lighting: '自然日光',
    }),
    'auto',
  );
  assert.equal(autoParsed.slotKind, 'carousel');
  assert.equal(autoParsed.tag, '轮播模板');
});

test('buildDualReferencePrompt 在携带风格参考图时注入双图分工约束', () => {
  const out = buildDualReferencePrompt('极简商业主图', 2, true);
  assert.match(out, /前 2 张参考图是「目标商品实拍图」/);
  assert.match(out, /最后 1 张参考图是「风格与构图参考图」/);
  assert.ok(out.endsWith('极简商业主图'));
  assert.equal(buildDualReferencePrompt('普通生图', 1, false), '普通生图');
});

test('distillStyleFromImage 支持 Gemini 与 OpenAI 多模态视觉后端', async () => {
  const geminiRes = await distillStyleFromImage(
    {
      backend: {
        kind: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash-image-preview',
        apiKey: 'AIza-test',
      },
      imageBytes: TINY_PNG,
      mimeType: 'image/png',
    },
    {
      fetch: async (url, init) => {
        assert.match(url, /:generateContent$/);
        const body = JSON.parse(init.body);
        assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'image/png');
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          name: '薄荷柔光轻奢风',
                          tag: '保真首图',
                          desc: '冷清柔光配植物点缀',
                          prompt:
                            '100%保留上传原图「{{product}}」外观，冷调柔光背景，凸显「{{sellingPoints}}」',
                        }),
                      },
                    ],
                  },
                },
              ],
            };
          },
        };
      },
    },
  );
  assert.equal(geminiRes.name, '薄荷柔光轻奢风');

  const openaiRes = await distillStyleFromImage(
    {
      backend: {
        kind: 'openai_chat',
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test',
      },
      imageBytes: TINY_PNG,
      mimeType: 'image/jpeg',
    },
    {
      fetch: async (url, init) => {
        assert.equal(url, 'https://api.example.com/v1/chat/completions');
        const body = JSON.parse(init.body);
        assert.equal(body.messages[1].content[1].type, 'image_url');
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      name: '科技暗调轮廓光',
                      tag: '3C主图',
                      desc: '深色质感台面与冷暖轮廓光',
                      prompt:
                        '100%保留上传原图「{{product}}」，深色台面轮廓光，突出「{{sellingPoints}}」',
                    }),
                  },
                },
              ],
            };
          },
        };
      },
    },
  );
  assert.equal(openaiRes.name, '科技暗调轮廓光');
});

test('parseDistilledSuiteReply 与 distillProductSuiteFromImages 支持多图整套蒸馏主图+详情分镜', async () => {
  const parsed = parseDistilledSuiteReply(
    JSON.stringify({
      name: '男装极简爆款套图',
      desc: '首图棚拍 + 场景轮播 + 详情工艺拆解',
      visualTone: '暖灰自然光',
      slots: [
        { group: 'main', role: '首图·棚拍', aspectRatio: '1:1', prompt: '极简暖灰棚拍首图' },
        { group: 'detail', role: '详情·面料微距', prompt: '微距展现面料走线细节' },
      ],
    }),
  );
  assert.equal(parsed.slots.length, 2);
  assert.equal(parsed.slots[1].aspectRatio, '3:4');
  assert.ok(parsed.slots[0].prompt.includes('{{product}}'));
  assert.ok(parsed.slots[1].prompt.includes('{{sellingPoints}}'));

  const res = await distillProductSuiteFromImages(
    {
      backend: {
        kind: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash-image-preview',
        apiKey: 'AIza-suite',
      },
      images: [
        { label: '首图(主图1)', bytes: TINY_PNG, mimeType: 'image/png' },
        { label: '轮播图(主图2)', bytes: TINY_PNG, mimeType: 'image/png' },
        { label: '详情图(首屏)', bytes: TINY_PNG, mimeType: 'image/png' },
      ],
      productHint: '男装夹克',
    },
    {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        // 1 段文本提示 + 3 张图
        assert.equal(body.contents[0].parts.length, 4);
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          name: '男装极简爆款套图',
                          desc: '首图棚拍与细节微距节奏',
                          visualTone: '暖灰自然光',
                          slots: [
                            {
                              group: 'main',
                              role: '首图 · 吸睛棚拍',
                              aspectRatio: '1:1',
                              prompt: '100%保留{{product}}，凸显{{sellingPoints}}',
                            },
                            {
                              group: 'detail',
                              role: '详情 · 工艺特写',
                              aspectRatio: '3:4',
                              prompt: '100%保留{{product}}，展示{{sellingPoints}}',
                            },
                          ],
                        }),
                      },
                    ],
                  },
                },
              ],
            };
          },
        };
      },
    },
  );
  assert.equal(res.name, '男装极简爆款套图');
  assert.equal(res.slots.length, 2);
});

test('resolveGeminiVisionModel 自动将生图专用模型切换至 gemini-2.5-flash 蒸馏，并在 404 时优雅回退', async () => {
  assert.deepEqual(resolveGeminiVisionModel('gemini-2.5-flash-image-preview'), {
    primary: 'gemini-2.5-flash',
    fallback: 'gemini-2.5-flash-image-preview',
  });
  assert.deepEqual(resolveGeminiVisionModel('imagen-3.0-generate-002'), {
    primary: 'gemini-2.5-flash',
  });
  assert.deepEqual(resolveGeminiVisionModel('gemini-2.5-pro'), {
    primary: 'gemini-2.5-pro',
  });

  const calledUrls = [];
  const res = await distillStyleFromImage(
    {
      backend: {
        kind: 'gemini',
        baseUrl: 'https://relay.example.com/v1beta',
        model: 'gemini-2.5-flash-image-preview',
        apiKey: 'AIza-demo',
      },
      imageBytes: Buffer.from([1, 2, 3]),
      mimeType: 'image/jpeg',
      slotKind: 'hero',
    },
    {
      fetch: async (url) => {
        calledUrls.push(url);
        if (url.includes('models/gemini-2.5-flash:generateContent')) {
          return { ok: false, status: 404 };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          name: '回退棚拍首图',
                          visualAnchors: ['居中75%'],
                          lighting: '左侧柔光',
                          backdrop: '浅灰石材',
                          palette: ['米白'],
                          layoutZone: '四周留白',
                          strippedEntities: [],
                        }),
                      },
                    ],
                  },
                },
              ],
            };
          },
        };
      },
    },
  );
  assert.equal(calledUrls.length, 2);
  assert.match(calledUrls[0], /models\/gemini-2\.5-flash:generateContent/);
  assert.match(calledUrls[1], /models\/gemini-2\.5-flash-image-preview:generateContent/);
  assert.equal(res.name, '回退棚拍首图');
});
