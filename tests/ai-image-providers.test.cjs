const test = require('node:test');
const assert = require('node:assert/strict');

const {
  generateWithProvider,
  probeProviderModels,
  testProviderConnection,
} = require('../dist-electron/electron/ai-image-providers');

// 1x1 合法 PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('OpenAI 协议：无参考图走 /images/generations，有参考图走 /images/edits multipart', async () => {
  const calls = [];
  const fetchMock = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        return { data: [{ b64_json: TINY_PNG.toString('base64') }] };
      },
    };
  };

  const res1 = await generateWithProvider(
    {
      provider: {
        protocol: 'openai',
        baseUrl: 'https://relay.example.com/v1',
        model: 'gpt-image-1',
        apiKey: 'sk-test-1',
      },
      prompt: '白色棚拍电商首图',
      aspectRatio: '1:1',
    },
    { fetch: fetchMock },
  );
  assert.equal(calls[0].url, 'https://relay.example.com/v1/images/generations');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-1');
  assert.deepEqual(res1.bytes, TINY_PNG);

  const res2 = await generateWithProvider(
    {
      provider: {
        protocol: 'openai',
        baseUrl: 'https://relay.example.com/v1',
        model: 'gpt-image-1',
        apiKey: 'sk-test-1',
      },
      prompt: '基于实拍图做卖点海报',
      aspectRatio: '3:4',
      referenceImages: [{ bytes: TINY_PNG, mimeType: 'image/png', name: 'ref.png' }],
    },
    { fetch: fetchMock },
  );
  assert.equal(calls[1].url, 'https://relay.example.com/v1/images/edits');
  assert.ok(calls[1].init.body instanceof FormData);
  assert.deepEqual(res2.bytes, TINY_PNG);
});

test('Gemini / Nano Banana 原生协议：携带参考图 inlineData 并解析返回图片', async () => {
  let capturedUrl = '';
  let capturedBody = null;
  const fetchMock = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [
            {
              content: {
                parts: [
                  { inlineData: { mimeType: 'image/png', data: TINY_PNG.toString('base64') } },
                ],
              },
            },
          ],
        };
      },
    };
  };

  const res = await generateWithProvider(
    {
      provider: {
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash-image-preview',
        apiKey: 'AIza-secret',
      },
      prompt: '生成高点击电商主图',
      aspectRatio: '1:1',
      referenceImages: [{ bytes: TINY_PNG, mimeType: 'image/png', name: 'ref.png' }],
    },
    { fetch: fetchMock },
  );
  assert.equal(
    capturedUrl,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image-preview:generateContent',
  );
  assert.equal(capturedBody.contents[0].parts.length, 2);
  assert.equal(capturedBody.contents[0].parts[1].inlineData.mimeType, 'image/png');
  assert.deepEqual(res.bytes, TINY_PNG);
});

test('火山引擎方舟即梦 Seedream 原生协议：支持参考图 dataUrl 并解析 b64_json', async () => {
  let capturedBody = null;
  const fetchMock = async (url, init) => {
    assert.equal(url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations');
    assert.equal(init.headers.Authorization, 'Bearer ark-secret');
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return { data: [{ b64_json: TINY_PNG.toString('base64') }] };
      },
    };
  };

  const res = await generateWithProvider(
    {
      provider: {
        protocol: 'volcengine',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-seedream-3-0-t2i-250415',
        apiKey: 'ark-secret',
      },
      prompt: '高端科技风主图',
      aspectRatio: '3:4',
      referenceImages: [{ bytes: TINY_PNG, mimeType: 'image/png', name: 'ref.png' }],
    },
    { fetch: fetchMock },
  );
  assert.equal(capturedBody.size, '900x1200');
  assert.ok(String(capturedBody.image || '').startsWith('data:image/png;base64,'));
  assert.deepEqual(res.bytes, TINY_PNG);
});

test('阿里云百炼通义万相 DashScope：提交异步任务 -> 轮询 -> 下载图片，且报错不泄露 API Key', async () => {
  let pollCount = 0;
  const fetchMock = async (url, init) => {
    if (url.endsWith('/services/aigc/text2image/image-synthesis')) {
      assert.equal(init.headers['X-DashScope-Async'], 'enable');
      return {
        ok: true,
        status: 200,
        async json() {
          return { output: { task_id: 'task-wanx-1', task_status: 'PENDING' } };
        },
      };
    }
    if (url.endsWith('/tasks/task-wanx-1')) {
      pollCount += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return pollCount < 2
            ? { output: { task_status: 'RUNNING' } }
            : {
                output: {
                  task_status: 'SUCCEEDED',
                  results: [{ url: 'https://cdn.aliyuncs.com/out.png' }],
                },
              };
        },
      };
    }
    if (url === 'https://cdn.aliyuncs.com/out.png') {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        async arrayBuffer() {
          return TINY_PNG.buffer.slice(
            TINY_PNG.byteOffset,
            TINY_PNG.byteOffset + TINY_PNG.byteLength,
          );
        },
      };
    }
    throw new Error(`unexpected url ${url}`);
  };

  const res = await generateWithProvider(
    {
      provider: {
        protocol: 'dashscope',
        baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
        model: 'wanx2.1-t2i-plus',
        apiKey: 'sk-dash-secret',
      },
      prompt: '极简电商主图',
      aspectRatio: '1:1',
    },
    { fetch: fetchMock, pollIntervalMs: 5 },
  );
  assert.equal(pollCount, 2);
  assert.deepEqual(res.bytes, TINY_PNG);

  // 401 鉴权失败：给出明确中文提示且绝不回显 API Key
  await assert.rejects(
    () =>
      testProviderConnection(
        {
          protocol: 'openai',
          baseUrl: 'https://relay.example.com/v1',
          model: 'gpt-image-1',
          apiKey: 'sk-DO-NOT-LEAK-THIS',
        },
        {
          fetch: async () => ({
            ok: false,
            status: 401,
            async text() {
              return 'Invalid API key sk-DO-NOT-LEAK-THIS';
            },
          }),
        },
      ),
    (err) => {
      assert.match(err.message, /API Key|鉴权|密钥/);
      assert.equal(err.message.includes('sk-DO-NOT-LEAK-THIS'), false);
      return true;
    },
  );
});

test('OpenAI 协议：支持多参考图、response_format 400 自动重试及 /images/edits 404 友好提示', async () => {
  // 1) response_format 被拒时自动去掉该参数重试成功
  const bodies = [];
  const res1 = await generateWithProvider(
    {
      provider: {
        protocol: 'openai',
        baseUrl: 'https://relay.example.com/v1',
        model: 'gpt-image-1',
        apiKey: 'sk-test-retry',
      },
      prompt: '纯文生图',
      aspectRatio: '1:1',
    },
    {
      fetch: async (_url, init) => {
        const b = JSON.parse(init.body);
        bodies.push(b);
        if (b.response_format) {
          return {
            ok: false,
            status: 400,
            async text() {
              return 'Unknown parameter: response_format';
            },
          };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { data: [{ b64_json: TINY_PNG.toString('base64') }] };
          },
        };
      },
    },
  );
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].response_format, 'b64_json');
  assert.equal('response_format' in bodies[1], false);
  assert.deepEqual(res1.bytes, TINY_PNG);

  // 2) 多张参考图使用 image[] 全部传入，且 /images/edits 返回 404 时给出清晰中文引导
  let capturedForm = null;
  await assert.rejects(
    () =>
      generateWithProvider(
        {
          provider: {
            protocol: 'openai',
            baseUrl: 'https://relay.example.com/v1',
            model: 'gpt-image-1',
            apiKey: 'sk-test-edits',
          },
          prompt: '多图垫图',
          aspectRatio: '1:1',
          referenceImages: [
            { bytes: TINY_PNG, mimeType: 'image/png', name: 'ref1.png' },
            { bytes: TINY_PNG, mimeType: 'image/png', name: 'ref2.png' },
          ],
        },
        {
          fetch: async (_url, init) => {
            capturedForm = init.body;
            return {
              ok: false,
              status: 404,
              async text() {
                return 'Not Found';
              },
            };
          },
        },
      ),
    /不支持参考图垫图接口/,
  );
  assert.equal(capturedForm.getAll('image[]').length, 2);
});

test('火山即梦与 Gemini 兼容降级：400 参数不兼容自动重试，安全拦截透传拒绝原因', async () => {
  // 1) 火山即梦纯 t2i 模型拒收 image 与 900x1200 时自动降级重试
  const volcBodies = [];
  const volcRes = await generateWithProvider(
    {
      provider: {
        protocol: 'volcengine',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-seedream-3-0-t2i-250415',
        apiKey: 'ark-test',
      },
      prompt: '海报主图',
      aspectRatio: '3:4',
      referenceImages: [{ bytes: TINY_PNG, mimeType: 'image/png', name: 'ref.png' }],
    },
    {
      fetch: async (_url, init) => {
        const b = JSON.parse(init.body);
        volcBodies.push(b);
        if (b.image || b.size === '900x1200') {
          return {
            ok: false,
            status: 400,
            async text() {
              return 'invalid parameter: image not support and size unsupported';
            },
          };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { data: [{ b64_json: TINY_PNG.toString('base64') }] };
          },
        };
      },
    },
  );
  assert.equal(volcBodies.length, 2);
  assert.equal('image' in volcBodies[1], false);
  assert.equal(volcBodies[1].size, '864x1152');
  assert.deepEqual(volcRes.bytes, TINY_PNG);

  // 2) Gemini 返回安全拦截/纯文本拒绝时，错误信息透传真实原因
  await assert.rejects(
    () =>
      generateWithProvider(
        {
          provider: {
            protocol: 'gemini',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            model: 'gemini-2.5-flash-image-preview',
            apiKey: 'AIza-secret',
          },
          prompt: '测试拦截',
          aspectRatio: '1:1',
        },
        {
          fetch: async () => ({
            ok: true,
            status: 200,
            async json() {
              return {
                promptFeedback: { blockReason: 'SAFETY' },
                candidates: [
                  {
                    finishReason: 'SAFETY',
                    content: { parts: [{ text: 'Request blocked by policy' }] },
                  },
                ],
              };
            },
          }),
        },
      ),
    (err) => {
      assert.match(err.message, /SAFETY/);
      assert.match(err.message, /Request blocked by policy/);
      return true;
    },
  );
});

test('probeProviderModels：免费拉取 OpenAI / Gemini 模型列表并标注生图/垫图/识图能力，DashScope 走鉴权+推荐兜底', async () => {
  // 1) OpenAI 兼容中转站：生图模型排最前，过滤 embedding/whisper
  const openaiRes = await probeProviderModels(
    {
      protocol: 'openai',
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-relay-123',
      purpose: 'image',
    },
    {
      fetch: async (url) => {
        assert.equal(url, 'https://relay.example.com/v1/models');
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              data: [
                { id: 'text-embedding-3-large' },
                { id: 'gpt-4o' },
                { id: 'gpt-image-1' },
                { id: 'dall-e-3' },
              ],
            };
          },
        };
      },
    },
  );
  assert.equal(openaiRes.source, 'remote');
  assert.equal(
    openaiRes.models.some((m) => m.id === 'text-embedding-3-large'),
    false,
  );
  assert.equal(openaiRes.models[0].id, 'gpt-image-1');
  assert.equal(openaiRes.models[0].imageGen, true);
  assert.equal(openaiRes.models[0].referenceEdit, true);
  const gpt4o = openaiRes.models.find((m) => m.id === 'gpt-4o');
  assert.equal(gpt4o.vision, true);
  assert.equal(gpt4o.imageGen, false);

  // 2) Gemini：剥离 models/ 前缀并识别原生生图+识图能力
  const geminiRes = await probeProviderModels(
    {
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-test',
      purpose: 'image',
    },
    {
      fetch: async (url) => {
        assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100');
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              models: [
                { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
                { name: 'models/gemini-2.5-flash-image-preview', displayName: 'Nano Banana' },
              ],
            };
          },
        };
      },
    },
  );
  assert.equal(geminiRes.source, 'remote');
  assert.equal(geminiRes.models[0].id, 'gemini-2.5-flash-image-preview');
  assert.equal(geminiRes.models[0].imageGen, true);
  assert.equal(geminiRes.models[0].referenceEdit, true);
  assert.equal(geminiRes.models[0].vision, true);

  // 3) DashScope：先做轻量鉴权探活再返回推荐清单
  const dashRes = await probeProviderModels(
    {
      protocol: 'dashscope',
      baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
      apiKey: 'sk-dash-ok',
    },
    {
      fetch: async () => ({
        ok: false,
        status: 404,
        async text() {
          return 'not found';
        },
      }),
    },
  );
  assert.equal(dashRes.source, 'fallback');
  assert.ok(dashRes.models.some((m) => m.id === 'wanx2.1-t2i-plus'));

  // 4) testProviderConnection 在 /models 返回列表中未找到所填模型时给出明确提醒
  const testRes = await testProviderConnection(
    {
      protocol: 'openai',
      baseUrl: 'https://relay.example.com/v1',
      model: 'wrong-model-name',
      apiKey: 'sk-relay-123',
    },
    {
      fetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { data: [{ id: 'gpt-image-1' }] };
        },
      }),
    },
  );
  assert.match(testRes.message, /未包含「wrong-model-name」/);
});
