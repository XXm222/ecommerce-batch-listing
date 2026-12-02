import type {
  DouyinBrandCandidate,
  DouyinBrandProbeResult,
  Shop,
} from '../../src/types';
import type { BrowserBridge } from '../browser-bridge';

export type { DouyinBrandCandidate, DouyinBrandProbeResult } from '../../src/types';

type PageProjection = {
  origin?: string;
  shopId?: string;
  leafId?: string | null;
  state?: 'unavailable' | 'empty' | 'candidates' | 'not_3c_page';
  reason?: string;
  candidates?: DouyinBrandCandidate[];
};

const ORIGIN = 'https://fxg.jinritemai.com';
const CABLE_LEAF = '1000007177';

/**
 * 页面脚本只观察当前既有页面：不派发事件、不改 DOM/state、不发 fetch/XHR，
 * 也不把 React key 当作业务 ID。
 * 候选 data 属性在真实业务语义独立证实前只作观察，ID 一律返回 null。
 */
export const DY_READ_VISIBLE_BRAND_PROBE = `
(() => {
  const clean = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
  const visible = (e) => {
    if (!e || !e.getBoundingClientRect) return false;
    const r = e.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0 || r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight) return false;
    for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || Number(s.opacity) === 0) return false;
    }
    return true;
  };
  const ref = (v) => v && v.__v_isRef ? v.value : v;
  const readIdentity = () => {
    const seen = new WeakSet(), q = [document.documentElement];
    let scanned = 0;
    const walk = (v, depth) => {
      if (!v || typeof v !== 'object' || depth > 9 || seen.has(v)) return null;
      seen.add(v);
      const ps = v.publishStore || v;
      const sf = ps && ps.schemaForm;
      const node = sf && sf.children && sf.children.goods_category;
      const value = ref(node && node.value);
      const leaf = value && (value.category_leaf_id || value.leaf_id);
      const shop = ps && ps.shopId;
      if (leaf && shop) return { leaf: String(leaf), shop: String(shop) };
      for (const k of Object.keys(v).slice(0, 120)) { try { const out = walk(v[k], depth + 1); if (out) return out; } catch {} }
      return null;
    };
    while (q.length && scanned++ < 5000) {
      const e = q.shift();
      for (const k of Object.keys(e)) if (k.startsWith('__reactFiber')) { try { const out = walk(e[k], 0); if (out) return out; } catch {} }
      for (const c of e.children) q.push(c);
    }
    return null;
  };
  if (location.origin !== '${ORIGIN}') return { origin: location.origin, state: 'unavailable', reason: '当前标签不是抖店后台' };
  const identity = readIdentity();
  if (!identity) return { origin: location.origin, shopId: '', leafId: null, state: 'unavailable', reason: '页面没有可同时验证的店铺与类目叶子' };
  if (identity.leaf !== '${CABLE_LEAF}') return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'not_3c_page' };
  const inputs = [...document.querySelectorAll('input,textarea')].filter(visible);
  const control = inputs.filter((e) => clean(e.getAttribute('aria-label') || e.getAttribute('placeholder') || '').includes('品牌'));
  if (control.length !== 1) return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'unavailable', reason: control.length ? '品牌控件不唯一' : '品牌控件未展开或不可见' };
  const owner = control[0].getAttribute('aria-controls') || control[0].getAttribute('aria-owns');
  if (!owner) return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'unavailable', reason: '品牌控件没有可验证的候选列表关联' };
  const list = document.getElementById(owner);
  if (!list || !visible(list)) return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'unavailable', reason: '品牌候选列表未展开、隐藏或不可验证' };
  const empty = clean(list.getAttribute('data-empty') || list.getAttribute('aria-label') || list.innerText);
  const rows = [...list.querySelectorAll('[role=option],[data-brand-id],[data-value-id],[data-option-id]')].filter(visible);
  if (!rows.length) {
    if (/无结果|暂无|未找到|没有/.test(empty)) return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'empty' };
    return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'unavailable', reason: '品牌列表没有明确候选或空结果标记' };
  }
  const candidates = rows.map((e) => ({
    label: clean(e.getAttribute('aria-label') || e.innerText),
    id: null,
  })).filter((x) => x.label);
  if (!candidates.length) return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'unavailable', reason: '品牌候选没有可读名称' };
  return { origin: location.origin, shopId: identity.shop, leafId: identity.leaf, state: 'candidates', candidates };
})()
`;

export async function probeVisibleDouyinBrand(
  bridge: BrowserBridge,
  shop: Shop,
): Promise<DouyinBrandProbeResult> {
  if (shop.platform !== 'douyin') return { status: 'unavailable', reason: '所选店铺不是抖店' };
  const bound = String(shop.douyinShopId || '').trim();
  if (!bound) return { status: 'unavailable', reason: '店铺没有绑定抖店平台编号' };
  const page = await bridge.eval<PageProjection>(DY_READ_VISIBLE_BRAND_PROBE);
  if (page.origin !== ORIGIN) return { status: 'unavailable', reason: '当前标签不是抖店后台' };
  if (page.leafId && page.leafId !== CABLE_LEAF)
    return { status: 'not_3c_page', leafId: page.leafId };
  if (page.shopId !== bound) return { status: 'unavailable', reason: '当前页面店铺身份未验证或与所选店铺不一致' };
  if (page.leafId !== CABLE_LEAF)
    return { status: 'unavailable', reason: '当前页面不是可验证的手机数据线叶子' };
  if (page.state === 'unavailable') return { status: 'unavailable', reason: page.reason || '品牌候选当前不可读' };
  if (page.state === 'empty') return { status: 'empty' };
  const candidates = page.candidates || [];
  if (!candidates.length) return { status: 'unavailable', reason: '品牌候选投影为空或格式不可信' };
  if (candidates.some((candidate) => !candidate.id)) return { status: 'candidates_without_id', candidates };
  const verified = candidates as Array<{ label: string; id: string }>;
  if (new Set(verified.map((candidate) => candidate.id)).size !== verified.length)
    return { status: 'unavailable', reason: '品牌候选编号重复，无法可靠关联' };
  return verified.length === 1 ? { status: 'unique', candidate: verified[0] } : { status: 'multiple', candidates: verified };
}
