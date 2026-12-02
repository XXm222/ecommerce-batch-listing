import type { BrowserBridge } from './browser-bridge';

/** 类目树节点：只有 id 与名称是稳定的，其余字段后台随时会变。 */
export type CategoryNode = { id: number; name: string; leaf: boolean };
/** 按 ID 反查出来的类目全路径，用于回显与校验。 */
export type CategoryDetail = { id: number; path: string; names: string[]; leaf: boolean };

const TTL = 7 * 24 * 60 * 60 * 1000;

/**
 * 类目树来自商家后台自己的接口（在商品编辑页同源请求）：
 *   GET /vodka/v2/mms/cat1List                  一级类目（只含本店可发布的）
 *   GET /vodka/v2/mms/categories?parentId=      子类目；叶子类目返回 null
 *   GET /vodka/v2/mms/category/detail?catId=    反查全路径
 * 结果按 parentId 缓存 7 天：类目树一年改几次，没必要每次都问。
 */
export class CategoryService {
  private readonly cache = new Map<string, { at: number; value: CategoryNode[] }>();
  private details = new Map<number, { at: number; value: CategoryDetail }>();

  constructor(
    private readonly bridge: BrowserBridge,
    /** 店铺/账号维度：类目树按店铺资质返回，不同店铺不能共用缓存。 */
    private readonly scope = 'default',
  ) {}

  private async request<T>(path: string): Promise<T> {
    // 直接用 fetch 会拿到 { verifyAuthToken } 的挑战响应：后台接口要带 anti-content，
    // 页面运行时已经注入了 __mms.fetch，走它才有完整签名。
    const code = `(async () => {
      // 页面运行时 __mms.fetch.get 直接把 result 返回出来（数组或对象），不套 { result }；
      // 原生 fetch 才是完整响应体。两种形状都认。
      const pick = (json) => {
        if (json && typeof json === 'object' && json.verifyAuthToken)
          return { ok: false, error: '后台要求重新验证，请先在浏览器确认店铺登录状态' };
        if (Array.isArray(json)) return { ok: true, result: json };
        if (json && typeof json === 'object' && 'result' in json)
          return { ok: json.success !== false, result: json.result };
        return { ok: !!json, result: json };
      };
      try {
        if (location.origin !== 'https://mms.pinduoduo.com') {
          return { ok: false, error: '当前页面不是拼多多商家后台，请先打开正确的店铺后台页面' };
        }
        const runtime = (window && window.__mms && window.__mms.fetch) || null;
        if (runtime && typeof runtime.get === 'function') {
          const data = await runtime.get(${JSON.stringify(path)});
          // 运行时直接返回数据本体（数组 / 对象），跟原生 fetch 的 {result} 包装不一样。
          if (Array.isArray(data)) return { ok: true, result: data };
          if (data && typeof data === 'object' && data.verifyAuthToken)
            return { ok: false, error: '后台要求重新验证，请先在浏览器确认店铺登录状态' };
          if (data && typeof data === 'object') {
            const value = data.verifyAuthToken ? undefined : data;
            if (value) return { ok: true, result: 'result' in value ? value.result : value };
          }
        }
        const res = await fetch(${JSON.stringify(path)}, { credentials: 'include' });
        const json = await res.json();
        return pick(json);
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    })()`;
    const raw = await this.bridge.eval<{ ok: boolean; result?: unknown; error?: string }>(
      code,
      15000,
    );
    if (!raw?.ok || raw.result === undefined) {
      throw new Error(
        `读取拼多多类目失败：${raw?.error || '后台没有返回类目数据'}。请确认浏览器已登录正确店铺后重试。`,
      );
    }
    return raw.result as T;
  }

  async roots(): Promise<CategoryNode[]> {
    const hit = this.cache.get(this.scope + ':roots');
    if (hit && Date.now() - hit.at < TTL) return hit.value;
    const rows = await this.request<Array<{ id: number; name: string }>>('/vodka/v2/mms/cat1List');
    if (!Array.isArray(rows))
      throw new Error('拼多多没有返回一级类目列表，请确认店铺登录状态后重试');
    const nodes = rows
      .filter((row) => Number.isInteger(row?.id) && row.id > 0)
      .map((row) => ({ id: row.id, name: String(row.name || ''), leaf: false }));
    this.cache.set(this.scope + ':roots', { at: Date.now(), value: nodes });
    return nodes;
  }

  async children(parentId: number): Promise<CategoryNode[]> {
    if (!Number.isInteger(parentId) || parentId <= 0) return [];
    const key = this.scope + ':children:' + parentId;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.value;
    const rows = await this.request<Array<Record<string, unknown>> | null>(
      `/vodka/v2/mms/categories?parentId=${parentId}`,
    );
    if (rows === null) {
      this.cache.set(key, { at: Date.now(), value: [] });
      return [];
    }
    if (!Array.isArray(rows)) throw new Error('拼多多没有返回子类目列表，请确认店铺登录状态后重试');
    const nodes = rows
      .map((row) => ({
        id: Number(row?.id),
        name: String(row?.cat_name || ''),
        // is_leaf=1 才是可选末级；leaf=2 表示还有下一层
        leaf: Number(row?.is_leaf) === 1,
      }))
      .filter((node) => Number.isInteger(node.id) && node.id > 0 && node.name);
    this.cache.set(key, { at: Date.now(), value: nodes });
    return nodes;
  }

  async detail(catId: number): Promise<CategoryDetail | undefined> {
    if (!Number.isInteger(catId) || catId <= 0) return undefined;
    const hit = this.details.get(catId);
    if (hit && Date.now() - hit.at < TTL) return hit.value;
    if (hit) this.details.delete(catId);
    const row = await this.request<Record<string, unknown> | null>(
      `/vodka/v2/mms/category/detail?catId=${catId}`,
    );
    if (row === null) return undefined;
    if (typeof row !== 'object' || Array.isArray(row))
      throw new Error('拼多多返回的类目详情格式不正确，请重试');
    const names = [1, 2, 3, 4]
      .map((index) => String(row[`cat_id_${index}_name`] || '').trim())
      .filter(Boolean);
    if (!names.length) return undefined;
    const detail: CategoryDetail = {
      id: catId,
      path: names.join(' > '),
      names,
      leaf: Number(row.level) >= 2,
    };
    this.details.set(catId, { at: Date.now(), value: detail });
    return detail;
  }
}
