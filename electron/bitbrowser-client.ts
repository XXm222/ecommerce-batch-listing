/**
 * 比特浏览器（BitBrowser）本机 Local API 客户端。
 *
 * 默认监听 http://127.0.0.1:54345，仅允许本机回环地址；
 * 仅提取窗口管理与 CDP 调试所需字段，绝不透传或落盘代理账号密码与 Cookie。
 */

export const BITBROWSER_DEFAULT_URL = 'http://127.0.0.1:54345';

let configuredDefaultApiUrl = BITBROWSER_DEFAULT_URL;

export function getDefaultBitBrowserApiUrl(): string {
  return configuredDefaultApiUrl;
}

export function setDefaultBitBrowserApiUrl(raw?: string): string {
  configuredDefaultApiUrl = normalizeBitBrowserApiUrl(raw);
  return configuredDefaultApiUrl;
}

/** 对备注中的 11 位中国大陆手机号做脱敏处理（例如 131****7187）。 */
export function maskBitBrowserRemark(text: string): string {
  return String(text || '').replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2');
}

export type BitBrowserProfile = {
  id: string;
  seq: number;
  name: string;
  coreProduct: string;
  coreVersion: string;
  cdpSupported: boolean;
  status: number;
  remark: string;
  running?: boolean;
  debugPort?: string;
};

export type BitBrowserOpenResult = {
  profileId: string;
  ws: string;
  http: string;
};

export type BitBrowserHealth = {
  available: boolean;
  message: string;
  apiUrl: string;
};

export type BitBrowserInspectResult = BitBrowserHealth & {
  latencyMs?: number;
  checkedAt?: string;
  profiles: BitBrowserProfile[];
};

type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;

/** 校验并规范化比特浏览器本机 API 地址：只允许无凭据的本机回环 HTTP 地址。 */
export function normalizeBitBrowserApiUrl(raw?: string): string {
  const value = String(raw || '').trim() || BITBROWSER_DEFAULT_URL;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('比特浏览器本地接口地址格式不正确');
  }
  if (parsed.username || parsed.password) {
    throw new Error('比特浏览器本地接口地址不能包含账号或密码凭据');
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('比特浏览器本地接口地址必须使用本机 HTTP 协议');
  }
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname.toLowerCase())) {
    throw new Error('比特浏览器本地接口地址仅允许本机回环地址（127.0.0.1 或 localhost）');
  }
  return parsed.origin;
}

function validateLoopbackWs(raw: unknown): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const parsed = new URL(text);
    if (
      parsed.protocol !== 'ws:' ||
      parsed.username ||
      parsed.password ||
      !['127.0.0.1', 'localhost'].includes(parsed.hostname.toLowerCase())
    ) {
      return '';
    }
    return parsed.href;
  } catch {
    return '';
  }
}

export class BitBrowserClient {
  readonly apiUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(apiUrl?: string, fetchImpl: FetchLike = fetch as unknown as FetchLike) {
    this.apiUrl = normalizeBitBrowserApiUrl(apiUrl || configuredDefaultApiUrl);
    this.fetchImpl = fetchImpl;
  }

  private async post<T>(
    endpoint: string,
    payload: Record<string, unknown>,
    timeoutMs = 8000,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.apiUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        msg?: string;
        data?: T;
      } | null;
      if (!res.ok || !data || data.success !== true) {
        throw new Error(data?.msg || '比特浏览器本地接口返回失败');
      }
      return data.data as T;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error('连接比特浏览器本地接口超时，请确认比特浏览器客户端已启动');
      }
      if (
        error instanceof TypeError ||
        ['ECONNREFUSED', 'ECONNRESET'].includes((error as NodeJS.ErrnoException)?.code || '')
      ) {
        throw new Error('未能连接比特浏览器本地接口（127.0.0.1:54345），请先启动比特浏览器客户端');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 检测本机比特浏览器客户端是否在线且 Local API 可用。 */
  async check(): Promise<BitBrowserHealth> {
    try {
      await this.post('/browser/list', { page: 0, pageSize: 1 }, 3000);
      return {
        available: true,
        message: '已连接本机比特浏览器',
        apiUrl: this.apiUrl,
      };
    } catch (error) {
      return {
        available: false,
        message: (error as Error).message || '比特浏览器未启动',
        apiUrl: this.apiUrl,
      };
    }
  }

  /** 读取本机比特浏览器窗口列表（脱敏，仅保留绑定与展示所需字段）。 */
  async listProfiles(pageSize = 200): Promise<BitBrowserProfile[]> {
    const data = await this.post<{ list?: Record<string, unknown>[] }>(
      '/browser/list',
      { page: 0, pageSize },
      8000,
    );
    const list = Array.isArray(data?.list) ? data.list : [];
    return list
      .map((item) => {
        const id = String(item.id || '').trim();
        if (!id) return null;
        const coreProduct = String(item.coreProduct || '')
          .trim()
          .toLowerCase();
        return {
          id,
          seq: typeof item.seq === 'number' ? item.seq : Number(item.seq || 0),
          name: String(item.name || '').trim(),
          coreProduct: coreProduct || 'unknown',
          coreVersion: String(item.coreVersion || '').trim(),
          cdpSupported: coreProduct === 'chrome',
          status: typeof item.status === 'number' ? item.status : Number(item.status || 0),
          remark: maskBitBrowserRemark(String(item.remark || '').trim()),
        };
      })
      .filter((item): item is BitBrowserProfile => item !== null)
      .sort((a, b) => a.seq - b.seq);
  }

  /** 只读查询当前存活窗口 PID 与本地调试端口（失败时优雅降级，不影响窗口列表展示）。 */
  async listRuntimeStatus(): Promise<{
    pids: Record<string, number>;
    ports: Record<string, string>;
  }> {
    const [pidsRes, portsRes] = await Promise.all([
      this.post<Record<string, unknown>>('/browser/pids/all', {}, 3000).catch(() => null),
      this.post<Record<string, unknown>>('/browser/ports', {}, 3000).catch(() => null),
    ]);
    const pids: Record<string, number> = {};
    if (pidsRes && typeof pidsRes === 'object') {
      for (const [id, rawPid] of Object.entries(pidsRes)) {
        const pid = Number(rawPid);
        if (id && Number.isFinite(pid) && pid > 0) pids[id] = pid;
      }
    }
    const ports: Record<string, string> = {};
    if (portsRes && typeof portsRes === 'object') {
      for (const [id, rawPort] of Object.entries(portsRes)) {
        const text = String(rawPort ?? '').trim();
        if (id && /^\d{2,5}$/.test(text)) ports[id] = text;
      }
    }
    return { pids, ports };
  }

  /** 一次性检测本机接口状态、延迟与全部窗口的实时运行状态和调试端口（纯只读）。 */
  async inspectProfiles(pageSize = 200): Promise<BitBrowserInspectResult> {
    const started = Date.now();
    const checkedAt = new Date().toISOString();
    try {
      const [profiles, runtime] = await Promise.all([
        this.listProfiles(pageSize),
        this.listRuntimeStatus(),
      ]);
      const latencyMs = Math.max(1, Date.now() - started);
      const enriched = profiles.map((p) => {
        const debugPort = runtime.ports[p.id];
        const running = Boolean(runtime.pids[p.id] || debugPort);
        return {
          ...p,
          running,
          ...(debugPort ? { debugPort } : {}),
        };
      });
      return {
        available: true,
        message: '已连接本机比特浏览器',
        apiUrl: this.apiUrl,
        latencyMs,
        checkedAt,
        profiles: enriched,
      };
    } catch (error) {
      return {
        available: false,
        message: (error as Error).message || '比特浏览器未启动',
        apiUrl: this.apiUrl,
        latencyMs: Math.max(1, Date.now() - started),
        checkedAt,
        profiles: [],
      };
    }
  }

  /** 启动或复用指定比特窗口并返回本机 CDP WebSocket 地址。 */
  async openProfile(profileId: string): Promise<BitBrowserOpenResult> {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('比特浏览器窗口编号不能为空');
    const data = await this.post<{ ws?: string; http?: string }>(
      '/browser/open',
      { id, args: [], queue: true },
      25000,
    );
    const ws = validateLoopbackWs(data?.ws);
    if (!ws) {
      throw new Error(
        '比特浏览器未返回有效的本机 CDP 调试地址，请确认该窗口使用 Chrome 内核且客户端版本正常',
      );
    }
    return {
      profileId: id,
      ws,
      http: String(data?.http || '').trim(),
    };
  }

  /** 关闭指定比特窗口（仅在显式需要时调用）。 */
  async closeProfile(profileId: string): Promise<void> {
    const id = String(profileId || '').trim();
    if (!id) return;
    await this.post('/browser/close', { id }, 8000);
  }
}
