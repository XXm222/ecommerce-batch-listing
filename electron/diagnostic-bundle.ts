import type {
  CategoryPropertySpec,
  DiagnosticBundle,
  DiagnosticUploadResult,
  PlatformId,
  Task,
} from '../src/types';
import { sanitizePropertySpecs } from './category-adaptation';

export const DIAGNOSTIC_MAX_BYTES = 200 * 1024;
export const DIAGNOSTIC_UPLOAD_SETTING_ID = 'diagnostic_upload_config';

const SENSITIVE_PATTERNS: [RegExp, string][] = [
  // API Keys / Bearer tokens / Cookies
  [/\b(?:sk|pk|pb|ghp|gho|AIza)[-_A-Za-z0-9]{8,}\b/g, '[REDACTED_KEY]'],
  [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [
    /(?:cookie|authorization|token|password|passwd|secret)\s*[:=]\s*[^\s;,"']+/gi,
    '[REDACTED_SECRET]',
  ],
  // 带查询参数的链接（可能含签名或会话参数）
  [/https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/gi, '[REDACTED_URL]'],
  // 邮箱与大陆手机号
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]'],
  [/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[REDACTED_PHONE]'],
];

/** 对自由文本做严格脱敏，确保不含密钥、Cookie、手机号、邮箱或带参 URL。 */
export function sanitizeDiagnosticText(raw: unknown, maxLen = 600): string {
  let out = String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [re, replacement] of SENSITIVE_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out.slice(0, maxLen);
}

export function validateDiagnosticUploadUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('请先在设置中填写诊断日志接收地址（HTTPS）');
  }
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('诊断日志接收地址格式不正确');
  }
  if (u.username || u.password) {
    throw new Error('诊断日志接收地址不能包含用户名或密码');
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('诊断日志接收地址必须使用 HTTPS（本机测试允许 http://127.0.0.1）');
  }
  return u.toString();
}

/**
 * 严格白名单构造脱敏诊断包：
 * 只允许软件版本、平台、报错阶段/码、脱敏报错文案、叶子类目、类目属性 Schema 与规格维度数；
 * 绝不携带店铺账号、Cookie、API Key、商品图片、售价/成本或任何个人身份信息。
 */
export function buildSanitizedDiagnosticBundle(input: {
  appVersion: string;
  platform: PlatformId;
  task?: Pick<Task, 'error' | 'checkpoint' | 'productSnapshot'> | null;
  categoryPath?: string;
  catId?: number;
  propertySpecs?: CategoryPropertySpec[];
  userNote?: string;
}): DiagnosticBundle {
  const snapshot = input.task?.productSnapshot;
  const categoryPath = sanitizeDiagnosticText(input.categoryPath || snapshot?.category || '', 180);
  const errorCode = sanitizeDiagnosticText(input.task?.error?.code || 'manual_feedback', 64);
  const errorStage = sanitizeDiagnosticText(input.task?.checkpoint?.step || '', 64);
  const rawDetails = input.task?.error?.details ? JSON.stringify(input.task.error.details) : '';
  const sanitizedMessage = sanitizeDiagnosticText(
    [input.task?.error?.message, rawDetails].filter(Boolean).join(' | '),
    600,
  );
  const skuDimensionCount = snapshot?.skus?.length
    ? Math.max(
        1,
        ...snapshot.skus.map(
          (s) =>
            String(s.spec || '')
              .split(/[/,，;；|]+/)
              .map((x) => x.trim())
              .filter(Boolean).length || 1,
        ),
      )
    : 0;

  let specs = sanitizePropertySpecs(input.propertySpecs || []).map((s) => ({
    ...s,
    options: s.options.slice(0, 30),
  }));

  const makeBundle = (propSpecs: CategoryPropertySpec[]): DiagnosticBundle => ({
    schemaVersion: 1,
    appVersion: sanitizeDiagnosticText(input.appVersion || 'unknown', 32),
    createdAt: new Date().toISOString(),
    platform: input.platform,
    errorCode,
    ...(errorStage ? { errorStage } : {}),
    sanitizedMessage,
    categoryPath,
    ...(typeof input.catId === 'number' && Number.isFinite(input.catId)
      ? { catId: input.catId }
      : {}),
    propertySpecs: propSpecs,
    skuDimensionCount,
    ...(input.userNote?.trim() ? { userNote: sanitizeDiagnosticText(input.userNote, 400) } : {}),
  });

  let bundle = makeBundle(specs);
  if (Buffer.byteLength(JSON.stringify(bundle), 'utf8') > DIAGNOSTIC_MAX_BYTES) {
    // 超过 200KB 时优先压缩选项列表长度，保证诊断包体积安全可控
    specs = specs.map((s) => ({ ...s, options: s.options.slice(0, 8) }));
    bundle = makeBundle(specs);
  }
  if (Buffer.byteLength(JSON.stringify(bundle), 'utf8') > DIAGNOSTIC_MAX_BYTES) {
    bundle = makeBundle(specs.slice(0, 20).map((s) => ({ ...s, options: [] })));
  }
  return bundle;
}

export async function uploadDiagnosticBundle(
  bundle: DiagnosticBundle,
  endpointUrl: string,
  deps: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): Promise<DiagnosticUploadResult> {
  const url = validateDiagnosticUploadUrl(endpointUrl);
  const payload = JSON.stringify(bundle);
  const bytes = Buffer.byteLength(payload, 'utf8');
  if (bytes > DIAGNOSTIC_MAX_BYTES) {
    throw new Error(`诊断包体积超过 ${Math.round(DIAGNOSTIC_MAX_BYTES / 1024)}KB 上限`);
  }
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const signal = AbortSignal.timeout(deps.timeoutMs ?? 15_000);
  const resp = await fetchFn(url, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'X-Diagnostic-Schema': String(bundle.schemaVersion),
    },
    body: payload,
  });
  if (!resp.ok) {
    throw new Error(`诊断日志上报失败（HTTP ${resp.status}），可改用「本地导出 JSON」手动发送`);
  }
  let receiptId: string | undefined;
  try {
    const body = (await resp.json()) as { id?: unknown; receiptId?: unknown; ticketId?: unknown };
    const rawId = body?.receiptId ?? body?.id ?? body?.ticketId;
    if (typeof rawId === 'string' && rawId.trim()) receiptId = rawId.trim().slice(0, 64);
  } catch {
    // 某些 Webhook（如飞书/Cloudflare Worker）可能返回纯文本 200 OK
  }
  return {
    ok: true,
    ...(receiptId ? { receiptId } : {}),
    message: receiptId
      ? `脱敏诊断日志已上报（回执编号：${receiptId}），感谢协助完善类目适配`
      : '脱敏诊断日志已上报成功，开发者会定期拉取并统一发新版适配',
  };
}
