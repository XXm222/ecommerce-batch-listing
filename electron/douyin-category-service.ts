import type { BrowserBridge } from './browser-bridge';

/** 类目节点：只保留 id/name/leaf 三件事，后台其它字段随时会变。 */
export type DouyinCategoryNode = { id: number; name: string; leaf: boolean };
export type DouyinCategoryDetail = { id: number; path: string; names: string[]; leaf: boolean };

type Parent = Map<number, number | null>;
type Names = Map<number, string>;

/**
 * 抖店类目树来自后台自己的接口（在店铺后台同源请求，签名由 sdk-glue 补）：
 *   GET /product/tproduct/getGoodsCategoryN            一级类目
 *   GET /product/tproduct/getGoodsCategoryN?cid=<父级>  子类目（叶子返回空数组）
 *
 * 后台只保证「本店可发布的类目」在里面，所以选到的一定是有资格的。
 * 返回体形状在不同版本里换过（`data` 直接是数组，或 `data.list`），解析一律做容错。
 */
export function normalizeDouyinCategoryRows(raw: unknown): DouyinCategoryNode[] {
  const list = pickList(raw);
  const out: DouyinCategoryNode[] = [];
  const seen = new Set<number>();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const id = Number(r.category_id ?? r.cid ?? r.id ?? 0);
    const name = String(r.category_name ?? r.name ?? r.cname ?? '').trim();
    if (!Number.isInteger(id) || id <= 0 || !name) continue;
    // enable === 0 表示本店没开通，选了也发布不了，直接不展示。
    if (Number(r.enable ?? 1) === 0) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const leaf = r.is_leaf === true || r.is_leaf === 1 || r.leaf === true || Number(r.is_leaf) === 1;
    out.push({ id, name, leaf });
  }
  return out;
}

function pickList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const r = raw as Record<string, unknown>;
    for (const key of ['list', 'data', 'categories', 'rows', 'items']) {
      const value = r[key];
      if (Array.isArray(value)) return value;
      if (value && typeof value === 'object') {
        const nested = pickList(value);
        if (nested.length) return nested;
      }
    }
  }
  return [];
}

/** 用已知的父级关系拼出一条路径；未知节点返回空数组（不猜）。 */
export function buildPath(id: number, names: Names, parents: Parent): number[] {
  const chain: number[] = [];
  let cursor: number | null | undefined = id;
  const guard = new Set<number>();
  while (cursor !== null && cursor !== undefined) {
    if (guard.has(cursor) || chain.length > 8) return [];
    guard.add(cursor);
    chain.unshift(cursor);
    cursor = parents.get(cursor) ?? null;
  }
  if (!chain.every((node) => names.has(node))) return [];
  return chain;
}

export class DouyinCategoryService {
  private readonly nodes = new Map<number, DouyinCategoryNode>();
  private readonly parents: Parent = new Map();
  private readonly names: Names = new Map();
  private rootsCache: { at: number; value: DouyinCategoryNode[] } | null = null;
  private readonly childCache = new Map<number, { at: number; value: DouyinCategoryNode[] }>();
  private static readonly TTL = 30 * 60 * 1000;

  constructor(private readonly bridge: BrowserBridge) {}

  private absorb(rows: DouyinCategoryNode[], parentId: number | null) {
    for (const node of rows) {
      this.nodes.set(node.id, node);
      this.names.set(node.id, node.name);
      if (!this.parents.has(node.id)) this.parents.set(node.id, parentId);
    }
  }

  private static unwrap(raw: unknown): unknown {
    if (raw && typeof raw === 'object' && 'value' in (raw as Record<string, unknown>))
      return (raw as Record<string, unknown>).value;
    return raw;
  }

  private async request(cid: number | null): Promise<DouyinCategoryNode[]> {
    const url =
      cid === null
        ? '/product/tproduct/getGoodsCategoryN?appid=1'
        : `/product/tproduct/getGoodsCategoryN?cid=${cid}&appid=1`;
    const code = `(async () => {
      try {
        if (location.origin !== 'https://fxg.jinritemai.com')
          return { ok: false, error: '当前页面不是抖店后台，请先在浏览器里打开抖店店铺后台' };
        const res = await fetch(${JSON.stringify(url)}, { credentials: 'include', headers: { accept: 'application/json' } });
        const json = await res.json();
        if (json && typeof json === 'object' && Number(json.code ?? 0) !== 0)
          return { ok: false, error: String(json.msg || json.message || '后台返回了错误') };
        return { ok: true, data: json };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    })()`;
    const raw = await this.bridge.eval<{ ok: boolean; data?: unknown; error?: string }>(code, 20000);
    const value = DouyinCategoryService.unwrap(raw) as
      | { ok?: boolean; data?: unknown; error?: string }
      | undefined;
    if (!value?.ok) {
      throw new Error(
        `读取抖店类目失败：${value?.error || '后台没有返回类目数据'}。请确认浏览器已登录抖店后台后重试。`,
      );
    }
    return normalizeDouyinCategoryRows(value.data);
  }

  async roots(): Promise<DouyinCategoryNode[]> {
    const hit = this.rootsCache;
    if (hit && Date.now() - hit.at < DouyinCategoryService.TTL) return hit.value;
    const rows = await this.request(null);
    this.absorb(rows, null);
    this.rootsCache = { at: Date.now(), value: rows };
    return rows;
  }

  async children(parentId: number): Promise<DouyinCategoryNode[]> {
    if (!Number.isInteger(parentId) || parentId <= 0) return [];
    const hit = this.childCache.get(parentId);
    if (hit && Date.now() - hit.at < DouyinCategoryService.TTL) return hit.value;
    const rows = await this.request(parentId);
    this.absorb(rows, parentId);
    const node = this.nodes.get(parentId);
    if (node && rows.length === 0) this.nodes.set(parentId, { ...node, leaf: true });
    this.childCache.set(parentId, { at: Date.now(), value: rows });
    return rows;
  }

  /**
   * 反查路径：已知父子关系就直接拼；未知就走一遍从根到目标的广度搜索（限 4 层）。
   * 找不到就返回 undefined，界面会提示「没能确认类目路径」，不编造。
   */
  async detail(catId: number): Promise<DouyinCategoryDetail | undefined> {
    if (!Number.isInteger(catId) || catId <= 0) return undefined;
    let chain = buildPath(catId, this.names, this.parents);
    if (!chain.length) {
      chain = await this.search(catId);
      if (!chain.length) return undefined;
    }
    const names = chain.map((id) => this.names.get(id) || '');
    return {
      id: catId,
      path: names.join(' > '),
      names,
      leaf: this.nodes.get(catId)?.leaf ?? true,
    };
  }

  private async search(target: number): Promise<number[]> {
    const roots = await this.roots();
    if (roots.some((node) => node.id === target)) return [target];
    const queue: { id: number; chain: number[] }[] = roots.map((node) => ({
      id: node.id,
      chain: [node.id],
    }));
    let visited = 0;
    while (queue.length && visited < 400) {
      const current = queue.shift() as { id: number; chain: number[] };
      visited += 1;
      if (current.chain.length >= 5) continue;
      const kids = await this.children(current.id);
      for (const kid of kids) {
        const chain = [...current.chain, kid.id];
        if (kid.id === target) return chain;
        if (!kid.leaf) queue.push({ id: kid.id, chain });
      }
    }
    return [];
  }
}
