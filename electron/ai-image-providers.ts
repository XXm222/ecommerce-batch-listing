import { LOCAL_IMAGE_MAX_BYTES } from '../src/domain';
import type { ImageProviderProtocol, ModelProbeResult, ProbedModelInfo } from '../src/types';

export type ProviderReferenceImage = {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
  name: string;
};

export type ProviderConnectionConfig = {
  protocol: ImageProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
};

export type ProviderGenerateRequest = {
  provider: ProviderConnectionConfig;
  prompt: string;
  aspectRatio: '1:1' | '3:4';
  referenceImages?: ProviderReferenceImage[];
  signal?: AbortSignal;
};

export type ProviderImageResult = {
  bytes: Buffer;
  mimeType?: string;
  revisedPrompt?: string;
};

export type ProviderDeps = {
  fetch?: typeof globalThis.fetch;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  timeoutMs?: number;
};

function sanitizeErrorText(text: string, apiKey: string): string {
  let clean = text.replace(/\s+/g, ' ').trim();
  if (apiKey) clean = clean.split(apiKey).join('***');
  clean = clean.replace(/\b(sk|AIza|ark)[A-Za-z0-9_\-]{6,}/g, '$1***');
  return clean.slice(0, 180);
}

function mapHttpError(status: number, rawText: string, apiKey: string, label: string): Error {
  const detail = sanitizeErrorText(rawText, apiKey);
  if (status === 401 || status === 403) {
    return new Error(
      `${label}鉴权失败（HTTP ${status}）：请检查 API Key 是否正确或是否有该模型权限`,
    );
  }
  if (status === 429) {
    return new Error(`${label}触发限频或额度不足（HTTP 429）：请降低并发或检查账户余额`);
  }
  if (status === 404) {
    return new Error(`${label}接口路径或模型不存在（HTTP 404）：请核对 Base URL 与模型名称`);
  }
  if (status >= 500) {
    return new Error(`${label}服务端暂时异常（HTTP ${status}）：请稍后重试`);
  }
  return new Error(`${label}请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`);
}

function buildSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return external ? AbortSignal.any([external, timeout]) : timeout;
}

async function downloadImageBytes(
  url: string,
  fetchFn: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<ProviderImageResult> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('生图平台返回的图片地址无效');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('生图平台返回了不支持的图片协议');
  }
  const resp = await fetchFn(u.toString(), { method: 'GET', signal });
  if (!resp.ok) {
    throw new Error(`下载生成图片失败（HTTP ${resp.status}）`);
  }
  const arrayBuf = await resp.arrayBuffer();
  const bytes = Buffer.from(arrayBuf);
  if (!bytes.length) throw new Error('下载到的生成图片为空');
  if (bytes.length > LOCAL_IMAGE_MAX_BYTES) {
    throw new Error('生图平台返回的单张图片超过 20MB 上限');
  }
  return {
    bytes,
    mimeType: resp.headers?.get?.('content-type') || undefined,
  };
}

function decodeBase64Image(b64: string): Buffer {
  const stripped = b64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
  const buf = Buffer.from(stripped, 'base64');
  if (!buf.length) throw new Error('生图平台返回的 Base64 图片为空');
  if (buf.length > LOCAL_IMAGE_MAX_BYTES) {
    throw new Error('生图平台返回的单张图片超过 20MB 上限');
  }
  return buf;
}

function aspectToOpenAiSize(aspect: '1:1' | '3:4'): string {
  return aspect === '3:4' ? '1024x1536' : '1024x1024';
}

function aspectToVolcSize(aspect: '1:1' | '3:4'): string {
  return aspect === '3:4' ? '900x1200' : '1024x1024';
}

function aspectToDashScopeSize(aspect: '1:1' | '3:4'): string {
  return aspect === '3:4' ? '768*1024' : '1024*1024';
}

async function generateOpenAi(
  req: ProviderGenerateRequest,
  fetchFn: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<ProviderImageResult> {
  const base = req.provider.baseUrl.replace(/\/+$/, '');
  const refs = req.referenceImages?.filter((r) => r.bytes.length > 0) || [];
  let resp: Response;

  if (refs.length > 0) {
    const form = new FormData();
    form.append('model', req.provider.model);
    form.append('prompt', req.prompt);
    form.append('size', aspectToOpenAiSize(req.aspectRatio));
    form.append('n', '1');
    const selectedRefs = refs.slice(0, 3);
    if (selectedRefs.length === 1) {
      const primary = selectedRefs[0];
      const blob = new Blob([new Uint8Array(primary.bytes)], { type: primary.mimeType });
      form.append('image', blob, primary.name || 'reference.png');
    } else {
      for (let i = 0; i < selectedRefs.length; i += 1) {
        const ref = selectedRefs[i];
        const blob = new Blob([new Uint8Array(ref.bytes)], { type: ref.mimeType });
        form.append('image[]', blob, ref.name || `reference-${i + 1}.png`);
      }
    }
    resp = await fetchFn(`${base}/images/edits`, {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${req.provider.apiKey}` },
      body: form,
    });
    if (!resp.ok && [404, 405, 501].includes(resp.status)) {
      throw new Error(
        `当前 OpenAI 兼容渠道不支持参考图垫图接口 /images/edits（HTTP ${resp.status}）；请清空参考图走纯文生图，或切换到支持垫图的 Gemini / 即梦渠道`,
      );
    }
  } else {
    const postGenerations = (includeResponseFormat: boolean) =>
      fetchFn(`${base}/images/generations`, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${req.provider.apiKey}`,
        },
        body: JSON.stringify({
          model: req.provider.model,
          prompt: req.prompt,
          n: 1,
          size: aspectToOpenAiSize(req.aspectRatio),
          ...(includeResponseFormat ? { response_format: 'b64_json' } : {}),
        }),
      });
    resp = await postGenerations(true);
    if (!resp.ok && resp.status === 400) {
      const errText = await resp.text().catch(() => '');
      if (/response_format/i.test(errText)) {
        resp = await postGenerations(false);
      } else {
        throw mapHttpError(resp.status, errText, req.provider.apiKey, 'OpenAI 兼容接口');
      }
    }
  }

  if (!resp.ok) {
    throw mapHttpError(
      resp.status,
      await resp.text().catch(() => ''),
      req.provider.apiKey,
      'OpenAI 兼容接口',
    );
  }
  const payload = (await resp.json()) as {
    data?: { b64_json?: string; url?: string; revised_prompt?: string }[];
  };
  const first = payload?.data?.[0];
  if (first?.b64_json) {
    return {
      bytes: decodeBase64Image(first.b64_json),
      revisedPrompt: first.revised_prompt,
    };
  }
  if (first?.url) {
    const downloaded = await downloadImageBytes(first.url, fetchFn, signal);
    return { ...downloaded, revisedPrompt: first.revised_prompt };
  }
  throw new Error('OpenAI 兼容接口未返回有效图片数据');
}

async function generateGemini(
  req: ProviderGenerateRequest,
  fetchFn: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<ProviderImageResult> {
  const base = req.provider.baseUrl.replace(/\/+$/, '');
  const modelPath = req.provider.model.startsWith('models/')
    ? req.provider.model
    : `models/${req.provider.model}`;
  const url = `${base}/${modelPath}:generateContent`;

  const parts: Record<string, unknown>[] = [{ text: req.prompt }];
  for (const ref of (req.referenceImages || []).slice(0, 3)) {
    parts.push({
      inlineData: {
        mimeType: ref.mimeType,
        data: ref.bytes.toString('base64'),
      },
    });
  }

  const postGemini = (withImageConfig: boolean) =>
    fetchFn(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': req.provider.apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT'],
          ...(withImageConfig ? { imageConfig: { aspectRatio: req.aspectRatio } } : {}),
        },
      }),
    });

  let resp = await postGemini(true);
  if (!resp.ok && resp.status === 400) {
    const errText = await resp.text().catch(() => '');
    if (/imageConfig|aspectRatio|Unknown name/i.test(errText)) {
      resp = await postGemini(false);
    } else {
      throw mapHttpError(resp.status, errText, req.provider.apiKey, 'Gemini 接口');
    }
  }

  if (!resp.ok) {
    throw mapHttpError(
      resp.status,
      await resp.text().catch(() => ''),
      req.provider.apiKey,
      'Gemini 接口',
    );
  }
  const payload = (await resp.json()) as {
    promptFeedback?: { blockReason?: string };
    candidates?: {
      finishReason?: string;
      content?: {
        parts?: {
          text?: string;
          inlineData?: { mimeType?: string; data?: string };
          inline_data?: { mime_type?: string; data?: string };
        }[];
      };
    }[];
  };
  const firstCandidate = payload?.candidates?.[0];
  const outParts = firstCandidate?.content?.parts || [];
  const textNotes: string[] = [];
  for (const part of outParts) {
    if (part.inlineData?.data) {
      return {
        bytes: decodeBase64Image(part.inlineData.data),
        mimeType: part.inlineData.mimeType,
      };
    }
    if (part.inline_data?.data) {
      return {
        bytes: decodeBase64Image(part.inline_data.data),
        mimeType: part.inline_data.mime_type,
      };
    }
    if (typeof part.text === 'string' && part.text.trim()) {
      textNotes.push(part.text.trim());
    }
  }
  const reasonParts = [
    payload?.promptFeedback?.blockReason ? `拦截原因：${payload.promptFeedback.blockReason}` : '',
    firstCandidate?.finishReason && firstCandidate.finishReason !== 'STOP'
      ? `结束状态：${firstCandidate.finishReason}`
      : '',
    textNotes.length
      ? `模型回复：${sanitizeErrorText(textNotes.join(' '), req.provider.apiKey)}`
      : '',
  ].filter(Boolean);
  throw new Error(
    reasonParts.length
      ? `Gemini 接口未返回图片内容（${reasonParts.join('；')}）`
      : 'Gemini 接口未返回图片内容，请确认所选模型支持图像生成',
  );
}

async function generateVolcengine(
  req: ProviderGenerateRequest,
  fetchFn: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<ProviderImageResult> {
  const base = req.provider.baseUrl.replace(/\/+$/, '');
  const refs = req.referenceImages?.filter((r) => r.bytes.length > 0) || [];
  const postVolc = (size: string, includeImage: boolean) => {
    const body: Record<string, unknown> = {
      model: req.provider.model,
      prompt: req.prompt,
      size,
      response_format: 'b64_json',
      watermark: false,
    };
    if (includeImage && refs.length > 0) {
      const selected = refs.slice(0, 3);
      body.image =
        selected.length === 1
          ? `data:${selected[0].mimeType};base64,${selected[0].bytes.toString('base64')}`
          : selected.map((r) => `data:${r.mimeType};base64,${r.bytes.toString('base64')}`);
    }
    return fetchFn(`${base}/images/generations`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${req.provider.apiKey}`,
      },
      body: JSON.stringify(body),
    });
  };

  let size = aspectToVolcSize(req.aspectRatio);
  let includeImage = refs.length > 0;
  let resp = await postVolc(size, includeImage);
  if (!resp.ok && resp.status === 400) {
    const errText = await resp.text().catch(() => '');
    const dropImage = includeImage && /\bimage\b|reference|i2i|not support/i.test(errText);
    const swapSize = size === '900x1200' && /\bsize\b|resolution|dimension/i.test(errText);
    if (dropImage || swapSize) {
      if (dropImage) includeImage = false;
      if (swapSize) size = '864x1152';
      resp = await postVolc(size, includeImage);
    } else {
      throw mapHttpError(resp.status, errText, req.provider.apiKey, '火山即梦接口');
    }
  }

  if (!resp.ok) {
    throw mapHttpError(
      resp.status,
      await resp.text().catch(() => ''),
      req.provider.apiKey,
      '火山即梦接口',
    );
  }
  const payload = (await resp.json()) as { data?: { b64_json?: string; url?: string }[] };
  const first = payload?.data?.[0];
  if (first?.b64_json) return { bytes: decodeBase64Image(first.b64_json) };
  if (first?.url) return downloadImageBytes(first.url, fetchFn, signal);
  throw new Error('火山引擎即梦接口未返回有效图片数据');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('生图任务已取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('生图任务已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function generateDashScope(
  req: ProviderGenerateRequest,
  fetchFn: typeof globalThis.fetch,
  signal: AbortSignal,
  pollIntervalMs: number,
  maxPollAttempts: number,
): Promise<ProviderImageResult> {
  const base = req.provider.baseUrl.replace(/\/+$/, '');
  const submitResp = await fetchFn(`${base}/services/aigc/text2image/image-synthesis`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${req.provider.apiKey}`,
      'X-DashScope-Async': 'enable',
    },
    body: JSON.stringify({
      model: req.provider.model,
      input: { prompt: req.prompt },
      parameters: {
        size: aspectToDashScopeSize(req.aspectRatio),
        n: 1,
      },
    }),
  });
  if (!submitResp.ok) {
    throw mapHttpError(
      submitResp.status,
      await submitResp.text().catch(() => ''),
      req.provider.apiKey,
      '阿里云通义万相',
    );
  }
  const submitted = (await submitResp.json()) as {
    output?: { task_id?: string; task_status?: string; results?: { url?: string }[] };
  };
  const immediateUrl = submitted?.output?.results?.[0]?.url;
  if (submitted?.output?.task_status === 'SUCCEEDED' && immediateUrl) {
    return downloadImageBytes(immediateUrl, fetchFn, signal);
  }
  const taskId = submitted?.output?.task_id;
  if (!taskId) throw new Error('阿里云通义万相未返回任务 ID');

  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    await sleep(pollIntervalMs, signal);
    const pollResp = await fetchFn(`${base}/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      signal,
      headers: { Authorization: `Bearer ${req.provider.apiKey}` },
    });
    if (!pollResp.ok) {
      throw mapHttpError(
        pollResp.status,
        await pollResp.text().catch(() => ''),
        req.provider.apiKey,
        '阿里云通义万相轮询',
      );
    }
    const polled = (await pollResp.json()) as {
      output?: {
        task_status?: string;
        message?: string;
        results?: { url?: string }[];
      };
    };
    const status = polled?.output?.task_status;
    if (status === 'SUCCEEDED') {
      const imageUrl = polled?.output?.results?.[0]?.url;
      if (!imageUrl) throw new Error('阿里云通义万相任务成功但未返回图片地址');
      return downloadImageBytes(imageUrl, fetchFn, signal);
    }
    if (status === 'FAILED' || status === 'CANCELED') {
      const msg = sanitizeErrorText(polled?.output?.message || status, req.provider.apiKey);
      throw new Error(`阿里云通义万相生图失败：${msg}`);
    }
  }
  throw new Error('阿里云通义万相生图超时，请稍后重试');
}

export async function generateWithProvider(
  req: ProviderGenerateRequest,
  deps: ProviderDeps = {},
): Promise<ProviderImageResult> {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? 90_000;
  const signal = buildSignal(timeoutMs, req.signal);

  switch (req.provider.protocol) {
    case 'openai':
      return generateOpenAi(req, fetchFn, signal);
    case 'gemini':
      return generateGemini(req, fetchFn, signal);
    case 'volcengine':
      return generateVolcengine(req, fetchFn, signal);
    case 'dashscope':
      return generateDashScope(
        req,
        fetchFn,
        signal,
        deps.pollIntervalMs ?? 2000,
        deps.maxPollAttempts ?? 40,
      );
    default:
      throw new Error('不支持的生图接口协议');
  }
}

export async function testProviderConnection(
  config: ProviderConnectionConfig,
  deps: ProviderDeps = {},
): Promise<{ ok: true; model: string; durationMs: number; message: string }> {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const signal = buildSignal(deps.timeoutMs ?? 15_000);
  const start = Date.now();
  const base = config.baseUrl.replace(/\/+$/, '');

  if (config.protocol === 'gemini') {
    const modelPath = config.model.startsWith('models/') ? config.model : `models/${config.model}`;
    const resp = await fetchFn(`${base}/${modelPath}`, {
      method: 'GET',
      signal,
      headers: { 'x-goog-api-key': config.apiKey },
    });
    if (!resp.ok) {
      throw mapHttpError(
        resp.status,
        await resp.text().catch(() => ''),
        config.apiKey,
        'Gemini 接口',
      );
    }
  } else if (config.protocol === 'dashscope') {
    // 使用极简轻量鉴权探活（查询不存在任务 ID：有效 Key 返回 404/400，无效 Key 返回 401/403）
    const resp = await fetchFn(`${base}/tasks/ping-auth-check`, {
      method: 'GET',
      signal,
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
    if (resp.status === 401 || resp.status === 403) {
      throw mapHttpError(
        resp.status,
        await resp.text().catch(() => ''),
        config.apiKey,
        '阿里云通义万相',
      );
    }
    if (resp.status >= 500) {
      throw mapHttpError(
        resp.status,
        await resp.text().catch(() => ''),
        config.apiKey,
        '阿里云通义万相',
      );
    }
  } else {
    // OpenAI 兼容 / 火山方舟：先查 /models 验证鉴权
    const resp = await fetchFn(`${base}/models`, {
      method: 'GET',
      signal,
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
    if (!resp.ok && resp.status !== 404) {
      const label = config.protocol === 'volcengine' ? '火山方舟接口' : 'OpenAI 兼容接口';
      throw mapHttpError(resp.status, await resp.text().catch(() => ''), config.apiKey, label);
    }
    if (resp.ok) {
      try {
        const payload = (await resp.json()) as {
          data?: { id?: string }[];
          models?: { id?: string; name?: string }[];
        };
        const list = extractModelIdsFromPayload(payload);
        if (list.length > 0 && !list.some((item) => item.id === config.model)) {
          const durationMs = Date.now() - start;
          return {
            ok: true,
            model: config.model,
            durationMs,
            message: `连接已通（${(durationMs / 1000).toFixed(2)} 秒），但可用模型列表未包含「${config.model}」，建议点「探测可用模型」核对`,
          };
        }
      } catch {
        // 某些兼容接口 /models 返回非标准 JSON，忽略列表校验
      }
    }
  }

  const durationMs = Date.now() - start;
  return {
    ok: true,
    model: config.model,
    durationMs,
    message: `连接验证通过 · ${config.model} · ${(durationMs / 1000).toFixed(2)} 秒`,
  };
}

const IMAGE_MODEL_RE =
  /(?:image|imagen|flux|seedream|wanx|dall-e|gpt-image|ideogram|midjourney|sdxl|stable-diffusion|qwen-image|kolors|jimeng|recraft|nano-banana|banana)/i;
const VISION_MODEL_RE =
  /(?:gemini-(?:1\.5|2\.|3\.)|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|qwen.*vl|doubao.*vision|glm-4v|glm-4\.5v|internvl|llava|vision|omni)/i;
const PURE_NON_VISION_RE =
  /(?:imagen|dall-e|flux|wanx|seedream|sdxl|t2i|embedding|whisper|tts|audio|moderation)/i;
const NON_CHAT_MODEL_RE = /(?:embedding|whisper|tts|moderation|babbage|davinci|rerank)/i;

const FALLBACK_MODELS_BY_PROTOCOL: Record<ImageProviderProtocol, string[]> = {
  gemini: [
    'gemini-2.5-flash-image-preview',
    'gemini-3.1-flash-image-preview',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
  ],
  openai: ['gpt-image-1', 'gpt-4o', 'flux-kontext-pro', 'dall-e-3'],
  volcengine: ['doubao-seedream-3-0-t2i-250415', 'doubao-seedream-4-0-250828'],
  dashscope: ['wanx2.1-t2i-plus', 'wanx2.1-t2i-turbo', 'wanx-v1'],
};

function extractModelIdsFromPayload(payload: {
  data?: { id?: string; name?: string }[];
  models?: { id?: string; name?: string; displayName?: string }[];
}): { id: string; label?: string }[] {
  const seen = new Set<string>();
  const out: { id: string; label?: string }[] = [];
  const rawList = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.models)
      ? payload.models
      : [];
  for (const item of rawList) {
    const rawId = String(item?.id || item?.name || '').trim();
    if (!rawId) continue;
    const cleanId = rawId.replace(/^models\//, '');
    if (!cleanId || seen.has(cleanId)) continue;
    seen.add(cleanId);
    const label =
      'displayName' in item && typeof item.displayName === 'string' && item.displayName.trim()
        ? item.displayName.trim()
        : undefined;
    out.push({ id: cleanId, label });
  }
  return out;
}

export function classifyProbedModel(
  id: string,
  protocol: ImageProviderProtocol,
  label?: string,
): ProbedModelInfo {
  const imageGen = IMAGE_MODEL_RE.test(id) || protocol === 'dashscope';
  const vision = VISION_MODEL_RE.test(id) && !PURE_NON_VISION_RE.test(id);
  let referenceEdit = false;
  if (imageGen) {
    if (protocol === 'dashscope') referenceEdit = false;
    else if (protocol === 'gemini') referenceEdit = !/imagen/i.test(id);
    else if (protocol === 'volcengine') referenceEdit = true;
    else referenceEdit = !/dall-e-3/i.test(id);
  }
  return {
    id,
    ...(label && label !== id ? { label } : {}),
    imageGen,
    referenceEdit,
    vision,
  };
}

/** 零费用探测可用模型列表（仅调用 /models 元数据接口，不产生生图/对话计费）。 */
export async function probeProviderModels(
  config: {
    protocol: ImageProviderProtocol;
    baseUrl: string;
    apiKey: string;
    purpose?: 'image' | 'agent';
  },
  deps: ProviderDeps = {},
): Promise<ModelProbeResult> {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const signal = buildSignal(deps.timeoutMs ?? 15_000);
  const start = Date.now();
  const base = config.baseUrl.replace(/\/+$/, '');
  const purpose = config.purpose ?? 'image';

  const sortModels = (list: ProbedModelInfo[]): ProbedModelInfo[] => {
    const filtered = list.filter((m) => !NON_CHAT_MODEL_RE.test(m.id));
    return filtered.sort((a, b) => {
      if (purpose === 'image') {
        const sa = (a.imageGen ? 4 : 0) + (a.referenceEdit ? 2 : 0) + (a.vision ? 1 : 0);
        const sb = (b.imageGen ? 4 : 0) + (b.referenceEdit ? 2 : 0) + (b.vision ? 1 : 0);
        if (sb !== sa) return sb - sa;
      } else {
        const sa = (!a.imageGen ? 4 : 0) + (a.vision ? 2 : 0);
        const sb = (!b.imageGen ? 4 : 0) + (b.vision ? 2 : 0);
        if (sb !== sa) return sb - sa;
      }
      return a.id.localeCompare(b.id);
    });
  };

  const makeFallback = (reason: string): ModelProbeResult => {
    const ids = FALLBACK_MODELS_BY_PROTOCOL[config.protocol] || FALLBACK_MODELS_BY_PROTOCOL.openai;
    const models = sortModels(
      ids.map((id) => ({ ...classifyProbedModel(id, config.protocol), recommended: true })),
    );
    return {
      ok: true,
      source: 'fallback',
      models,
      durationMs: Date.now() - start,
      message: reason,
    };
  };

  if (config.protocol === 'dashscope') {
    const resp = await fetchFn(`${base}/tasks/ping-auth-check`, {
      method: 'GET',
      signal,
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
    if (resp.status === 401 || resp.status === 403 || resp.status >= 500) {
      throw mapHttpError(
        resp.status,
        await resp.text().catch(() => ''),
        config.apiKey,
        '阿里云通义万相',
      );
    }
    return makeFallback('通义万相不提供公开模型列表接口，已校验密钥并列出常用推荐模型');
  }

  if (config.protocol === 'gemini') {
    const resp = await fetchFn(`${base}/models?pageSize=100`, {
      method: 'GET',
      signal,
      headers: { 'x-goog-api-key': config.apiKey },
    });
    if (resp.status === 404 || resp.status === 405) {
      return makeFallback('该中转站未开放 /models 列表接口，已列出常用 Gemini 模型供参考');
    }
    if (!resp.ok) {
      throw mapHttpError(
        resp.status,
        await resp.text().catch(() => ''),
        config.apiKey,
        'Gemini 接口',
      );
    }
    const payload = (await resp.json()) as {
      models?: { name?: string; displayName?: string }[];
    };
    const extracted = extractModelIdsFromPayload(payload);
    if (!extracted.length) {
      return makeFallback('接口未返回可用模型清单，已列出常用 Gemini 模型供参考');
    }
    const models = sortModels(
      extracted.map((item) => classifyProbedModel(item.id, 'gemini', item.label)),
    );
    return {
      ok: true,
      source: 'remote',
      models,
      durationMs: Date.now() - start,
      message: `已探测到 ${models.length} 个可用模型（免费接口，未扣额度）`,
    };
  }

  // OpenAI 兼容 / 火山方舟
  const resp = await fetchFn(`${base}/models`, {
    method: 'GET',
    signal,
    headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
  });
  if (resp.status === 404 || resp.status === 405) {
    return makeFallback('该接口未开放 /models 列表查询，已列出常用推荐模型供参考');
  }
  if (!resp.ok) {
    const label = config.protocol === 'volcengine' ? '火山方舟接口' : 'OpenAI 兼容接口';
    throw mapHttpError(resp.status, await resp.text().catch(() => ''), config.apiKey, label);
  }
  const payload = (await resp.json()) as {
    data?: { id?: string }[];
    models?: { id?: string; name?: string }[];
  };
  const extracted = extractModelIdsFromPayload(payload);
  if (!extracted.length) {
    return makeFallback('接口返回的模型列表为空，已列出常用推荐模型供参考');
  }
  const models = sortModels(
    extracted.map((item) => classifyProbedModel(item.id, config.protocol, item.label)),
  );
  return {
    ok: true,
    source: 'remote',
    models,
    durationMs: Date.now() - start,
    message: `已探测到 ${models.length} 个可用模型（免费接口，未扣额度）`,
  };
}
