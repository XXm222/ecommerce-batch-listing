import { douyinInstallation } from '../../src/domain';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserBridge } from '../browser-bridge';
import type { ExecutionContext } from '../execution';
import { ExecutionError } from '../execution';
import type { CategoryPropertySpec, Product, Shop, Task } from '../../src/types';
import { DOUYIN_MODEL_DEFAULTS } from './douyin-model-template';
import {
  DOUYIN_PROFILE_DEFAULTS,
  loadDouyinProfile,
  validateProfile,
  type DouyinProfile,
} from './douyin-profile';
import { sizeBucketFromSpec } from './douyin-parse';
import { resolveCategoryMapping } from './douyin-category';
import { getDouyinCategoryPlugin, type DouyinCategoryPlugin } from './douyin-category-plugin';
import { buildDouyinCapabilities, type DouyinCapabilities } from './douyin-capabilities';
import { runSiteSave } from './douyin-site-save';
import {
  type CategoryAttributeAgent,
  type CategoryFieldSpec,
  type CategoryRecipe,
  schemaFieldsFromDouyin,
} from '../category-attribute-agent';

// ============================================================================
// 抖店「接口模式」：与 pdd-api-draft.ts 同一条路线
//   不在 Node 里算签名 → 把请求放进已登录的页面里发（sdk-glue 自己补 a_bogus）
//   先落盘意图（saveAttemptedAt）→ 再动手 → 最后用 previewDetail 读回核对
// 所有可变项都走 douyin-profile.ts（见文档 50），这里不留魔法值。
// 实测依据：项目文档/44、46、47、48、49
// ============================================================================

export interface DyField {
  value?: unknown;
  label?: string;
  rules?: unknown;
  options?: { value_id: string | number; value_name: string }[];
  property_id?: string | number;
  property_name?: string;
  items?: DyField[];
  additions?: Record<string, unknown>;
  [key: string]: unknown;
}
export interface DySchema {
  context: Record<string, unknown>;
  global: Record<string, unknown>;
  model: Record<string, DyField>;
}
export interface DyCategory {
  /** 服务端实测返回 id/name/parent_cid/level/enable/is_leaf；老版本上有 category_id/category_name */
  id?: string | number;
  name?: string;
  category_id?: string | number;
  category_name?: string;
  parent_cid?: string | number;
  level?: number;
  enable?: number;
  is_leaf?: boolean;
  children?: DyCategory[];
}

export const dyCatId = (c: DyCategory): string => String(c.id ?? c.category_id ?? '');
export const dyCatName = (c: DyCategory): string => String(c.name ?? c.category_name ?? '');
/**
 * 多值属性的文本拆成单个值：导出时用「、」拼接（见 attributesFromSchema），
 * 这里允许中英文逗号一起兼容，方便运营手改。
 */
export function splitAttributeValues(text: string): string[] {
  return String(text || '')
    .split(/[、,，]/)
    .map((one) => one.trim())
    .filter(Boolean);
}
/**
 * 单个属性值 → 后台选项：先精确，再按去单位/全角归一，最后按纯数字唯一命中。
 * 后台选项常带单位（如 45 对应「45%」），所以三步都不能少。
 */
export function matchAttributeOption(
  opts: { value_id: string | number; value_name: string }[],
  text: string,
): { value_id: string | number; value_name: string } | undefined {
  const raw = String(text ?? '');
  const norm = (s: string) =>
    String(s)
      .replace(/[\s\u3000%％．。]/g, '')
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .toLowerCase();
  const want = norm(raw);
  const nameOf = (o: unknown) =>
    String(
      (o as { value_name?: unknown; option_name?: unknown })?.value_name ??
        (o as { option_name?: unknown })?.option_name ??
        '',
    );
  return (
    opts.find((o) => nameOf(o) === raw) ||
    opts.find((o) => norm(nameOf(o)) === want) ||
    (() => {
      const n = Number(raw.replace(/[^\d.]/g, ''));
      if (!Number.isFinite(n) || n <= 0) return undefined;
      const same = opts.filter((o) => Number(nameOf(o).replace(/[^\d.]/g, '')) === n);
      return same.length === 1 ? same[0] : undefined;
    })()
  );
}
export interface DyTemplate {
  template_id: string;
  template_name: string;
  service_price?: number | string;
  /** 原始 template_info（服务端真实字段都在这一层） */
  template_info?: Record<string, unknown>;
  /** 模板要求的 SKU 属性（顶层已归一化，key = prop_id） */
  props?: DyTemplateProp[];
  sku_property_info?: {
    data?: {
      key: string;
      property_name: string;
      optional_item_list?: { value_id: number | string; value_name: string }[];
    }[];
  };
}

/** 到店安装模板要求的单个 SKU 属性 */
export interface DyTemplateProp {
  key: string;
  prop_name: string;
  attribute_type: number;
  options: { value_id: number | string; value_name: string }[];
}

/** 服务端原始模板条目：{ template_info, service_product_item_list, service_property_data } */
interface DyTemplateRaw {
  template_id?: string;
  template_name?: string;
  template_info?: Record<string, unknown>;
  service_property_data?: {
    sku_property_info?: {
      header?: DyTemplateHeader[];
      sku_property_items?: unknown[];
    };
    product_property_info?: unknown;
  };
  sku_property_info?: DyTemplate['sku_property_info'];
}

interface DyTemplateHeader {
  key: string;
  title?: string;
  attribute_type?: number;
  optional_list?: string[];
  optional_item_list?: { value_id: number | string; value_name: string }[];
  prop_id?: number | string;
}

/** 页面里执行：用站点自己的 fetch 发请求（签名、cookie、_aToken 都由页面负责） */
async function dyPageApi(input: {
  route: string;
  method: 'GET' | 'POST';
  body?: unknown;
  /** 表单编码的原始 body（如删除草稿的 product_ids[])；给了它就不再 JSON 序列化 */
  formBody?: string;
  headers?: Record<string, string>;
  shop: { name: string; account: string };
  identity: DouyinProfile['identity'];
}) {
  const text = document.body ? document.body.innerText.slice(0, 4000) : '';
  const header = (document.querySelector('header') ||
    document.querySelector('[class*=header]')) as HTMLElement | null;
  const headText = (header?.innerText || '').slice(0, 2000);
  const cfg = input.identity;
  const hasAny = (words: string[]) => words.some((w) => w && headText.includes(w));
  const looksLoggedIn = hasAny(cfg.loggedInText) || cfg.loggedInText.some((w) => text.includes(w));
  if (location.origin !== cfg.origin) return { ok: false, identity: true };
  if (!looksLoggedIn && cfg.loginPageText.some((w) => text.includes(w)))
    return { ok: false, identity: true };
  if (
    cfg.requireShopName &&
    input.shop.name &&
    headText &&
    !headText.includes(input.shop.name) &&
    !text.includes(input.shop.name)
  )
    return { ok: false, identity: true };
  try {
    const init: RequestInit = { method: input.method, credentials: 'include' };
    if (input.headers && Object.keys(input.headers).length) init.headers = { ...input.headers };
    if (input.method === 'POST') {
      // 头部必须"单值化"：同时给 Content-Type 与 content-type 会被 fetch 合并成
      // "application/json, application/json;charset=utf-8"，服务端解析不出 body（10002 schema参数为空）。
      const h: Record<string, string> = {
        'content-type': input.formBody
          ? 'application/x-www-form-urlencoded;charset=UTF-8'
          : 'application/json;charset=utf-8',
      };
      for (const [k, v] of Object.entries(input.headers || {})) h[k.toLowerCase()] = v;
      if (input.formBody) {
        // 站点自己的删除请求就是表单编码（product_ids%5B%5D=…&appid=1），照抄
        delete h['content-type'];
        h['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
      }
      init.headers = h;
      init.body = input.formBody ? input.formBody : JSON.stringify(input.body ?? {});
    }
    const res = await fetch(input.route, init);
    const raw = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      return { ok: false, status: res.status, text: raw.slice(0, 300) };
    }
    return { ok: true, status: res.status, value: json };
  } catch (e) {
    return { ok: false, text: String(e) };
  }
}

/** 页面里执行：把本地字节拼成 File 交给站点自己的上传口 */
async function dyPageUpload(input: {
  files: { name: string; mime: string; b64: string }[];
  origin: string;
  url: string;
  fieldName: string;
  extra: Record<string, unknown>;
}) {
  if (location.origin !== input.origin) return { ok: false, identity: true };
  try {
    const fd = new FormData();
    input.files.forEach((f, i) => {
      const bin = atob(f.b64);
      const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      fd.append(
        input.fieldName.replace('{i}', String(i)),
        new File([bytes], f.name, { type: f.mime }),
      );
    });
    if (input.extra && Object.keys(input.extra).length)
      fd.append('extra', JSON.stringify(input.extra));
    const res = await fetch(input.url, { method: 'POST', body: fd, credentials: 'include' });
    const text = await res.text();
    let json: { code?: number; errno?: number; msg?: string; data?: string[] } | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, status: res.status, text: text.slice(0, 200) };
    }
    if ((json?.code ?? 0) !== 0 || !Array.isArray(json?.data))
      return { ok: false, status: res.status, text: text.slice(0, 300) };
    return { ok: true, status: res.status, urls: json.data };
  } catch (e) {
    return { ok: false, text: String(e) };
  }
}

/** 页面里执行：取请求要带的东西（__token 优先取页面 store，_lid 现生成） */
async function dyPageMeta(input: {
  origin: string;
  tokenCookie: string;
  csrfCookie: string;
  bid: string;
  lidMode: 'numeric12' | 'timestamp' | 'empty';
}) {
  const cookie = document.cookie || '';
  const read = (name: string) => {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (cookie.match(new RegExp('(?:^|;\\s*)' + esc + '=([^;]+)')) || [])[1] || '';
  };
  // 站点自己保存商品时用的 __token 是 store 里的 user.token（不是 cookie 里那个，两者会不同步）；
  // cookie 里的 passport_csrf_token 是兜底。
  let storeToken = '';
  try {
    const w = window as unknown as { $storeGetters?: unknown };
    let raw: unknown = w.$storeGetters || sessionStorage.getItem('storeGetters');
    if (typeof raw === 'string') raw = JSON.parse(raw);
    const user =
      raw && typeof raw === 'object' ? (raw as { user?: { token?: unknown } }).user : undefined;
    storeToken = String((user && user.token) || '');
  } catch (e) {
    storeToken = '';
  }
  const token = storeToken || read(input.tokenCookie);
  const csrf = read(input.csrfCookie);
  return {
    ok: location.origin === input.origin && !!token,
    token,
    csrf,
    tokenSource: storeToken ? 'store' : 'cookie',
    lid:
      input.lidMode === 'numeric12'
        ? String(Math.floor(1e11 + Math.random() * 9e11))
        : input.lidMode === 'timestamp'
          ? String(Date.now()) + '000'
          : '',
    bid: input.bid,
  };
}

/**
 * 用页面自己的 ffa-goods 模块现算保存签名（request_extra._aToken）。
 * 不自己实现密文：模块里的生成器读的是站点自己的配置，异版本升级也不会算错。
 */
/**
 * 让站点自己保存：把 model 注入页面 publishStore.schemaForm.state 后调用 saveGoods()。
 * 签名、__token、_lid、X-TT 头、session_publish_id 全部由站点自己算（这才是唯一稳定过风控的姿势）。
 */
async function dyPageSiteSave(input: { model: Record<string, unknown>; timeoutMs: number }) {
  const findStore = (): Record<string, unknown> | null => {
    const seen = new Set<unknown>();
    let hit: Record<string, unknown> | null = null;
    const walk = (v: unknown, depth: number) => {
      if (depth > 7 || hit || v === null || typeof v !== 'object' || seen.has(v)) return;
      seen.add(v);
      const o = v as Record<string, unknown>;
      try {
        const ps = o.publishStore as { schemaForm?: unknown } | undefined;
        if (ps && ps.schemaForm) {
          hit = o;
          return;
        }
      } catch (e) {}
      let keys: string[] = [];
      try {
        keys = Object.keys(o).slice(0, 60);
      } catch (e) {
        return;
      }
      for (const k of keys) {
        try {
          walk(o[k], depth + 1);
        } catch (e) {}
        if (hit) return;
      }
    };
    const el = document.getElementById('root') || document.body;
    const roots: unknown[] = [];
    for (const k of Object.keys(el)) {
      if (k.indexOf('__reactContainer$') === 0 || k.indexOf('__reactFiber$') === 0) {
        roots.push((el as unknown as Record<string, unknown>)[k]);
      }
    }
    const queue = roots.slice();
    let n = 0;
    while (queue.length && n < 5000 && !hit) {
      const f = queue.shift() as Record<string, unknown> | undefined;
      n += 1;
      if (!f) continue;
      walk(f.memoizedProps, 0);
      walk(f.memoizedState, 0);
      if (f.child) queue.push(f.child);
      if (f.sibling) queue.push(f.sibling);
    }
    return hit;
  };

  const owner = findStore();
  if (!owner) return { ok: false, error: '页面里找不到 publishStore（不在商品发布向导里）' };
  type Store = {
    schemaForm?: { state?: { value?: Record<string, unknown> } };
    saveGoods?: () => Promise<unknown>;
  };
  const ps = (owner as { publishStore?: Store }).publishStore;
  if (!ps || !ps.schemaForm || !ps.schemaForm.state)
    return { ok: false, error: 'publishStore.schemaForm 不存在' };
  if (typeof ps.saveGoods !== 'function')
    return { ok: false, error: 'publishStore.saveGoods 不存在' };

  const state = ps.schemaForm.state;
  for (let i = 0; i < 60; i++) {
    const n = Object.keys((state.value as Record<string, unknown>) || {}).length;
    if (n >= 25) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const val = (state.value as Record<string, unknown>) || {};
  const injected: string[] = [];
  for (const k of Object.keys(input.model)) {
    val[k] = input.model[k];
    injected.push(k);
  }

  type Cap = { url: string; status: number; text: string };
  const caps: Cap[] = [];
  const X = XMLHttpRequest.prototype;
  const openOrig = X.open;
  const sendOrig = X.send;
  X.open = function (this: XMLHttpRequest & { __u?: string }, m: string, u: string | URL) {
    this.__u = String(u);
    return (openOrig as unknown as (this: XMLHttpRequest, m: string, u: string) => void).call(
      this,
      m,
      String(u),
    );
  } as typeof X.open;
  X.send = function (
    this: XMLHttpRequest & { __u?: string },
    b?: Document | XMLHttpRequestBodyInit | null,
  ) {
    const self = this;
    if (self.__u && self.__u.indexOf('WithSchema') >= 0) {
      self.addEventListener('load', () => {
        caps.push({
          url: String(self.__u).slice(0, 150),
          status: self.status,
          text: String(self.responseText).slice(0, 600),
        });
      });
    }
    return sendOrig.call(this, b);
  } as typeof X.send;

  let err: string | undefined;
  try {
    await ps.saveGoods();
  } catch (e) {
    err = String((e as Error)?.message || e).slice(0, 200);
  }
  const loops = Math.max(1, Math.ceil(input.timeoutMs / 300));
  for (let i = 0; i < loops; i++) {
    if (caps.length) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  X.open = openOrig;
  X.send = sendOrig;

  if (err) return { ok: false, error: '站点保存抛错：' + err, injected };
  if (!caps.length)
    return { ok: false, error: '站点保存没有发出 WithSchema 请求（表单未通过前端校验）', injected };
  const cap = caps[caps.length - 1];
  let parsed: { code?: number; msg?: string; errno?: number; data?: { product_id?: string } } = {};
  try {
    parsed = JSON.parse(cap.text);
  } catch (e) {
    return {
      ok: false,
      error: '站点保存响应不是 JSON：' + cap.text.slice(0, 120),
      injected,
      url: cap.url,
    };
  }
  return {
    ok: (parsed.code ?? 0) === 0,
    code: parsed.code,
    msg: parsed.msg || '',
    pid: (parsed.data && parsed.data.product_id) || '',
    url: cap.url,
    injected,
  };
}

async function dyPageSign(input: { chunkKey: string; moduleHint: string }) {
  const w = window as unknown as Record<string, unknown> & {
    __dyReq?: (id: string) => unknown;
    __dySigMod?: string;
  };
  type Req = ((id: string) => unknown) & { c?: Record<string, unknown[]> };
  /** 拿一个 webpack 运行时：逐个候选 chunk 试 push，然后用 moduleHint 真去 new 一下，
   *  能拿到 publishStore.genSignatureNew 的才是对的那个运行时。
   *  （别再用「缓存里模块源码含 genSignatureNew」判断——打包后源码里没有这个字符串。） */
  const usable = (r: Req): boolean => {
    try {
      const mod = r(input.moduleHint) as Record<string, unknown>;
      if (!mod || typeof mod !== 'object') return false;
      for (const key of Object.keys(mod)) {
        const C = mod[key];
        if (typeof C !== 'function') continue;
        try {
          const inst = new (
            C as new (o: unknown) => { publishStore?: { genSignatureNew?: unknown } }
          )({});
          if (inst && inst.publishStore && typeof inst.publishStore.genSignatureNew === 'function')
            return true;
        } catch (e) {
          continue;
        }
      }
    } catch (e) {
      return false;
    }
    return false;
  };
  const grab = (): Req | null => {
    const dbg: unknown[] = [];
    (w as { __dySignDbg?: unknown[] }).__dySignDbg = dbg;
    const all = Object.keys(w);
    // chunkKey 支持前缀：以 ':' 或 '*' 结尾时按 startsWith 匹配（站点版本号会漂），精确相等仍优先
    const ck = String(input.chunkKey || '');
    const isPrefix = ck.endsWith(':') || ck.endsWith('*');
    const bare = isPrefix ? ck.replace(/\*$/, '') : ck;
    const order = [
      ...all.filter((k) => !!ck && (k === ck || (isPrefix && k.startsWith(bare)))),
      ...all.filter((k) => k !== ck && /^@ecom-mcenter\//.test(k)),
      ...all.filter((k) => k.indexOf('webpackChunk') >= 0),
    ];
    for (const k of order) {
      const arr = w[k] as unknown;
      if (!Array.isArray(arr) || typeof (arr as { push?: unknown }).push !== 'function') {
        dbg.push({ k, why: 'no-push' });
        continue;
      }
      let got: Req | null = null;
      // chunk id 必须每次唯一：webpack 对已处理过的 chunk id 会直接忽略（不调 runtime）
      const probeId = '__dy_sign_' + Math.random().toString(36).slice(2, 10);
      try {
        (arr as { push: (v: unknown) => void }).push([
          [probeId],
          {},
          (r: unknown) => {
            got = r as Req;
          },
        ]);
      } catch (e) {
        dbg.push({ k, why: 'push-throw', e: String(e).slice(0, 80) });
        continue;
      }
      if (!got) {
        dbg.push({ k, why: 'no-callback' });
        continue;
      }
      let ok = false;
      try {
        ok = usable(got);
      } catch (e) {
        dbg.push({ k, why: 'usable-throw', e: String(e).slice(0, 80) });
        continue;
      }
      if (ok) {
        w.__dyReq = got as (id: string) => unknown;
        dbg.push({ k, why: 'ok' });
        return got;
      }
      let modKeys: unknown = null;
      try {
        const m = (got as unknown as (id: string) => unknown)(String(input.moduleHint)) as
          Record<string, unknown> | undefined;
        modKeys = m ? Object.keys(m) : null;
      } catch (e) {
        modKeys = 'req-throw:' + String(e).slice(0, 60);
      }
      dbg.push({ k, why: 'not-usable', modKeys, hint: input.moduleHint });
    }
    return null;
  };
  const cached = w.__dyReq as Req | undefined;
  const req = cached && usable(cached) ? cached : grab();
  if (!req) return { ok: false, stage: 'require' };
  const fromModule = (id: string) => {
    try {
      const mod = req(id) as Record<string, unknown>;
      for (const key of Object.keys(mod || {})) {
        const C = mod[key];
        if (typeof C !== 'function') continue;
        try {
          const inst = new (
            C as new (o: unknown) => {
              publishStore?: {
                genSignatureNew?: () => { request_extra?: unknown };
                setSignatureConfig?: () => void;
              };
            }
          )({});
          const st = inst && inst.publishStore;
          if (st && typeof st.genSignatureNew === 'function') {
            try {
              if (typeof st.setSignatureConfig === 'function') st.setSignatureConfig();
            } catch (e) {}
            const out = st.genSignatureNew();
            if (out && out.request_extra) return out.request_extra;
          }
        } catch (e) {}
      }
    } catch (e) {}
    return null;
  };
  if (input.moduleHint) {
    const hit = fromModule(input.moduleHint);
    if (hit) return { ok: true, extra: hit, module: input.moduleHint };
  }
  if (w.__dySigMod) {
    const hit = fromModule(w.__dySigMod);
    if (hit) return { ok: true, extra: hit, module: w.__dySigMod };
  }
  const cache = (req.c || {}) as Record<string, unknown[]>;
  const ids = Object.keys(cache);
  // 兜底：按原型方法认 goodsStore（模块 id 变了也能找到），只实例化"看起来像"的类
  for (const id of ids) {
    let mod: Record<string, unknown>;
    try {
      mod = req(id) as Record<string, unknown>;
    } catch (e) {
      continue;
    }
    for (const key of Object.keys(mod || {})) {
      const C = mod[key];
      if (typeof C !== 'function' || !C.prototype) continue;
      const names = Object.getOwnPropertyNames(C.prototype);
      if (names.indexOf('getSchema') < 0 && names.indexOf('setGoodsCategory') < 0) continue;
      const hit = fromModule(id);
      if (hit) {
        w.__dySigMod = id;
        return { ok: true, extra: hit, module: id };
      }
    }
  }
  return { ok: false, stage: 'scan', candidates: ids.length, modules: ids.length };
}

/**
 * 取「页面本次发布会话」的 context.token / n_token。
 * 站点在进创建页时由服务端下发一次，存进 goodsStore.context.ctx，之后所有保存都用这一个；
 * 自己另外调 getSchema 拿到的新 token 会被风控判成「非官方途径」。
 */
async function dyPageSession() {
  type Ctx = {
    token?: string;
    n_token?: string;
    feature?: Record<string, unknown>;
    product_id?: string;
  };
  const out: {
    ok: boolean;
    token?: string;
    nToken?: string;
    feature?: Record<string, unknown>;
    productId?: string;
    stage?: string;
  } = {
    ok: false,
  };
  const readFrom = (holder: unknown) => {
    const h = holder as { goodsStore?: { context?: { ctx?: Ctx }; schema?: { context?: Ctx } } };
    const ctx = (h &&
      h.goodsStore &&
      ((h.goodsStore.context && h.goodsStore.context.ctx) ||
        (h.goodsStore.schema && h.goodsStore.schema.context))) as Ctx | undefined;
    if (ctx && ctx.token) {
      out.ok = true;
      out.token = ctx.token;
      out.nToken = ctx.n_token || ctx.token;
      out.feature = ctx.feature;
      out.productId = ctx.product_id;
      return true;
    }
    return false;
  };
  try {
    // 向导第 1 步时页面上还没有 categoryProperties 那类节点，所以逐个元素找 fiber，
    // 从任意一个节点往上走都能碰到挂了 goodsStore 的 Context。
    const roots: Element[] = [];
    const preferred = document.querySelector<HTMLElement>(
      '[class*=categoryPropertiesItemWrapper], [class*=formWrapper], form',
    );
    if (preferred) roots.push(preferred);
    const all = document.querySelectorAll<HTMLElement>('div, span, button, input, label');
    for (let i = 0; i < all.length && roots.length < 260; i++) roots.push(all[i]);
    if (!roots.length) roots.push(document.body);
    for (const el of roots) {
      let fiber: unknown = null;
      for (const k of Object.keys(el)) {
        if (k.indexOf('__reactFiber') === 0 || k.indexOf('__reactInternal') === 0) {
          fiber = (el as unknown as Record<string, unknown>)[k];
          break;
        }
      }
      let node = fiber as {
        return?: unknown;
        dependencies?: { firstContext?: { memoizedValue?: unknown } };
      } | null;
      let guard = 0;
      while (node && guard++ < 60) {
        const mv =
          node.dependencies &&
          node.dependencies.firstContext &&
          node.dependencies.firstContext.memoizedValue;
        if (mv) {
          const cand = mv as { store?: unknown; goodsStore?: unknown };
          if (readFrom(cand)) return out;
          if (cand && cand.store && readFrom(cand.store)) return out;
        }
        node = (node.return || null) as typeof node;
      }
    }
  } catch (e) {
    /* ignore */
  }
  // 兜底：ffa-goods 单例（有些页面 store 就挂在模块实例上）
  try {
    const w = window as unknown as Record<string, unknown> & { __dyStore?: unknown };
    if (w.__dyStore && readFrom(w.__dyStore)) return out;
  } catch (e) {
    /* ignore */
  }
  out.stage = 'not-found';
  return out;
}

/**
 * 保存后的读回容错参数。只影响「读回」这一层：读回失败时最多再 GET 几次，
 * 绝不重新提交保存（提交次数永远只有一次）。
 * 默认 0 次重试，保持既有行为；测试/上层需要时显式打开。
 */
export type DouyinSaveRecoveryOptions = {
  readbackRetries?: number;
  readbackDelayMs?: number;
};

/**
 * 严格数字解析：只接受「123」「123.45」「1,234.50」「¥123.45」这种。
 * 负号、字母、单位、多个小数点一律抛错——以前用 replace(/[^\d.]/g,'') 会把
 * 「-12」洗成「12」、「1abc2」洗成「12」，错得神不知鬼不觉。
 * 空串返回 NaN，交给调用方决定「留空」还是「报错」。
 */
export function parseDouyinQuantity(raw: unknown, what: string): number {
  const text = String(raw ?? '').trim();
  if (!text) return NaN;
  const cleaned = text.replace(/[¥￥$,\s]/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(cleaned))
    throw new ExecutionError(
      'invalid_product',
      `${what}「${text}」不合法：只能填数字（可带小数），不要带负号、字母或单位`,
      'edit_product',
    );
  return Number(cleaned);
}

/** 从抖店 getSchema 返回的 category_properties.items 提取统一的类目属性 Schema。 */
export function extractDouyinCategorySchema(schema: DySchema): CategoryPropertySpec[] {
  const items = (schema?.model?.category_properties?.items as unknown as DyField[]) || [];
  const seen = new Set<string>();
  const out: CategoryPropertySpec[] = [];
  for (const it of items) {
    const name = String(it.property_name || it.label || '').trim();
    if (!name || seen.has(name) || /品牌/.test(name)) continue;
    seen.add(name);
    const add = (it.additions || {}) as Record<string, unknown>;
    const rawRules = (it as Record<string, unknown>).rules;
    const required = Boolean(
      it.required ||
      add.required ||
      (Array.isArray(rawRules) && rawRules.some((r: any) => r?.required)),
    );
    const opts = Array.isArray(it.options)
      ? Array.from(
          new Set(
            it.options
              .map((o: any) => String(o?.value_name ?? o?.name ?? o?.label ?? '').trim())
              .filter(Boolean),
          ),
        ).slice(0, 80)
      : [];
    const uiType = String(add.ui_type || '').toLowerCase();
    const isMulti = Boolean(it.multiple || add.multiple || /multi|checkbox/.test(uiType));
    const controlType: CategoryPropertySpec['controlType'] =
      opts.length === 0 ? 'text' : isMulti ? 'multi' : 'single';
    out.push({
      name,
      required,
      controlType,
      options: opts,
    });
  }
  return out.sort((a, b) => Number(b.required) - Number(a.required));
}

/** 仅把当前抖店 Schema 真实存在的属性合并进商品属性，避免混入拼多多固定字段引发跳过提示噪音。 */
export function mergeAdaptedDouyinAttributes(
  derived: Record<string, string>,
  manual: Record<string, string>,
  adaptedAttrs: Record<string, string>,
  schemaFields: Pick<CategoryFieldSpec, 'name'>[],
): Record<string, string> {
  const validNames = new Set(schemaFields.map((f) => f.name).filter(Boolean));
  const merged: Record<string, string> = { ...derived, ...manual };
  for (const [k, v] of Object.entries(adaptedAttrs || {})) {
    if (v && validNames.has(k)) merged[k] = v;
  }
  return merged;
}
export class DouyinApiDraft {
  /** 配置必须按 Shop.id 隔离：同一进程执行不同店铺时绝不复用上一家店的 profile。 */
  private profileCache = new Map<string, { profile: DouyinProfile; sources: string[] }>();
  /** 最近一次组包时被跳过的类目属性（标签名），用来在任务里说清楚「填了但没用上」。 */
  private lastSkippedAttributes: string[] = [];
  private profileSources: string[] = [];
  private shopIdCache = '';

  constructor(
    private bridge: BrowserBridge,
    private directory: string,
    private checkIdentity: () => Promise<void>,
    private categoryAgent?: CategoryAttributeAgent,
  ) {}

  /** 只读探测抖店目标类目的真实属性 Schema 与运费模板（不保存草稿、不写任何店铺数据）。 */
  async probeCategorySchema(
    shop: Shop,
    categoryInput: string,
  ): Promise<{
    categoryPath: string;
    catId: number;
    properties: CategoryPropertySpec[];
    freightTemplates: string[];
  }> {
    const readonlyContext: ExecutionContext = {
      guard: () => {},
      patch: () => {},
      step: async (_name: string, fn: () => Promise<unknown>) => fn(),
      log: () => {},
    } as unknown as ExecutionContext;
    const pathArr = String(categoryInput || '')
      .split(/[>/｜|→]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const resolved = await this.resolveCategory(shop, readonlyContext, pathArr);
    const leaf = resolved.leaf;
    const schema = await this.schema(shop, readonlyContext, leaf);
    const properties = extractDouyinCategorySchema(schema);
    const categoryPath = pathArr.join(' > ') || categoryInput.trim();
    const freightTemplates: string[] = [];
    try {
      const opts = await this.freightOptions(shop, readonlyContext);
      for (const o of opts || []) {
        const label = String(o?.label || '').trim();
        if (label && !freightTemplates.includes(label)) freightTemplates.push(label);
      }
    } catch {
      // 运费模板拉取失败不影响类目属性探测
    }
    return {
      categoryPath,
      catId: Number(leaf) || 0,
      properties,
      freightTemplates,
    };
  }

  /** 配置：默认值 → <userData>/douyin/profile.json → <userData>/douyin/shops/<id>.json */
  private profile(shop?: Shop): DouyinProfile {
    const shopId = String((shop as unknown as { id?: string })?.id || '');
    const cached = this.profileCache.get(shopId);
    if (cached) {
      this.profileSources = cached.sources;
      return cached.profile;
    }
    const loaded = loadDouyinProfile(this.directory, shopId || undefined);
    this.profileSources = loaded.sources;
    if (loaded.warnings.length)
      throw new ExecutionError(
        'invalid_product',
        '抖店配置有问题：' + loaded.warnings.join('；'),
        'edit_product',
      );
    this.profileCache.set(shopId, { profile: loaded.profile, sources: loaded.sources });
    return loaded.profile;
  }

  /** 供界面/诊断用：当前生效的配置与来源 */
  describeProfile(shop?: Shop): { profile: DouyinProfile; sources: string[] } {
    return { profile: this.profile(shop), sources: this.profileSources };
  }

  private url(
    shop: Shop | undefined,
    key: 'schema' | 'categories' | 'detail',
    arg: string,
  ): string {
    const p = this.profile(shop);
    const tpl = p.endpoints[key];
    const token = key === 'schema' ? '{leaf}' : key === 'categories' ? '{cid}' : '{id}';
    return tpl.replace(token, encodeURIComponent(arg));
  }

  private saveUrl(shop: Shop | undefined, productId?: string): string {
    const p = this.profile(shop);
    const base = productId ? p.endpoints.update : p.endpoints.create;
    const qs = `appid=${p.save.appid}&check_status=${p.save.checkStatus}`;
    return base + (base.includes('?') ? '&' : '?') + qs;
  }

  private async request<T = unknown>(
    route: string,
    method: 'GET' | 'POST',
    body: unknown,
    shop: Shop,
    context: ExecutionContext,
    opts: { formBody?: string } = {},
  ): Promise<{ status: number; value: T }> {
    context.guard();
    const p = this.profile(shop);
    let payload = body;
    // 只有「保存/编辑商品」这两个写接口必须带站点算的 request_extra._aToken；
    // 其余 POST（batch_get_available_template / refetchSchema / asyncCheck 等）不带也能过，
    // 所以签名失败时不该把整条任务判死（实测签名运行时不是每次页面都挂载）。
    const isSaveRoute = route === p.endpoints.create || route === p.endpoints.update;
    if (method === 'POST' && p.meta.signature.enabled && !opts.formBody) {
      const attempt = async () =>
        this.bridge
          .eval<{ ok: boolean; extra?: Record<string, unknown>; stage?: string }>(
            '(' +
              dyPageSign.toString() +
              ')(' +
              JSON.stringify({
                chunkKey: p.meta.signature.chunkKey,
                moduleHint: p.meta.signature.moduleHint,
              }) +
              ')',
          )
          .catch(
            () =>
              ({ ok: false, stage: 'eval-failed' }) as {
                ok: boolean;
                extra?: Record<string, unknown>;
                stage?: string;
              },
          );
      let sig = await attempt();
      // 直接通道常常在页面刚打开、fa-goods 运行时还没挂载时就来发保存请求：
      // 这时 stage='require'，等页面把自己的 bundle 跑起来就能算出来（实测 2~8s）。
      if (!sig?.ok && isSaveRoute) {
        const deadline = Date.now() + (p.meta.signature.waitMs || 20000);
        while (!sig?.ok && Date.now() < deadline) {
          await new Promise((res) => setTimeout(res, 1200));
          sig = await attempt();
        }
      }
      if (sig?.ok && sig.extra) {
        const cur =
          (body && typeof body === 'object'
            ? (body as Record<string, unknown>).request_extra
            : undefined) || {};
        payload = {
          ...(body as Record<string, unknown>),
          request_extra: { ...(sig.extra as object), ...(cur as object) },
        };
      } else if (isSaveRoute && p.meta.signature.required) {
        throw new ExecutionError(
          'platform_changed',
          '抖店保存签名生成失败（页面里找不到 ffa-goods 的 genSignatureNew：' +
            (sig?.stage || '未知') +
            '）。站点升级过，请联系开发者更新 chunkKey / moduleHint。',
          'retry',
        );
      } else {
        console.log(
          '    · 签名没算出来（' + (sig?.stage || '未知') + '），这个请求不需要签名，继续',
        );
      }
    }
    const result = await this.bridge.eval<{
      ok: boolean;
      status?: number;
      value?: T;
      identity?: boolean;
      text?: string;
    }>(
      '(' +
        dyPageApi.toString() +
        ')(' +
        JSON.stringify({
          route,
          method,
          body: payload,
          formBody: opts.formBody,
          headers: method === 'POST' ? p.meta.requestHeaders : undefined,
          shop: { name: shop.name, account: shop.account },
          identity: p.identity,
        }) +
        ')',
    );
    if (!result?.ok)
      throw new ExecutionError(
        result?.identity ? 'shop_changed' : 'platform_changed',
        '抖店接口未确认：' + route + (result?.text ? '（' + result.text + '）' : ''),
        'inspect_form',
      );
    return { status: result.status ?? 200, value: result.value as T };
  }

  /** 取页面侧的请求元信息：__token / _lid / _bid */
  async meta(
    shop: Shop | undefined,
    context: ExecutionContext,
  ): Promise<{ token: string; lid: string; bid: string }> {
    context.guard();
    const p = this.profile(shop);
    const r = await this.bridge.eval<{ ok: boolean; token?: string; lid?: string; bid?: string }>(
      '(' +
        dyPageMeta.toString() +
        ')(' +
        JSON.stringify({
          origin: p.identity.origin,
          tokenCookie: p.meta.tokenCookie,
          csrfCookie: p.meta.csrfCookie,
          bid: p.meta.bid,
          lidMode: p.meta.lidMode,
        }) +
        ')',
    );
    if (!r?.ok || !r.token)
      throw new ExecutionError(
        'shop_changed',
        `取不到抖店 __token（cookie ${p.meta.tokenCookie} 缺失），请重新登录`,
        'confirm_shop',
      );
    const lid =
      r.lid ||
      (p.meta.lidMode === 'numeric12'
        ? String(Math.floor(1e11 + Math.random() * 9e11))
        : p.meta.lidMode === 'timestamp'
          ? String(Date.now()) + '000'
          : '');
    return { token: r.token, lid, bid: r.bid || p.meta.bid };
  }

  /** 页面本次发布会话的 context.token（风控认这个，不认我们自己 getSchema 拿到的） */
  async session(
    shop: Shop | undefined,
    context: ExecutionContext,
  ): Promise<{ token: string; nToken: string; feature?: Record<string, unknown> }> {
    const cfg = this.profile(shop);
    void cfg;
    void context;
    const r = await this.bridge.eval<{
      ok: boolean;
      token?: string;
      nToken?: string;
      feature?: Record<string, unknown>;
    }>(`(${dyPageSession.toString()})()`);
    if (!r?.ok || !r.token) return { token: '', nToken: '' };
    return { token: r.token, nToken: r.nToken || r.token, feature: r.feature };
  }

  /** 解析素材库存图：正常导入只有 assets/<sha256>，没有 path。 */
  private imageFilePath(p: Product, ref: string): string {
    const asset = p.images?.[ref] as { id?: string; url?: string; path?: string } | undefined;
    const mediaId = /^media:\/\/asset\/([a-f0-9]{64})$/i.exec(String(asset?.url || ''))?.[1];
    const id = String(asset?.id || mediaId || '');
    if (/^[a-f0-9]{64}$/i.test(id)) return path.join(this.directory, 'assets', id);
    if (path.isAbsolute(ref)) return ref;
    if (asset?.path)
      return path.isAbsolute(asset.path) ? asset.path : path.resolve(this.directory, asset.path);
    return path.resolve(this.directory, ref);
  }

  /** 图片：已经是 http(s) 的资产直接用，其余读本地字节走站点上传口 */
  async uploadImages(p: Product, context: ExecutionContext, shop?: Shop): Promise<string[]> {
    const cfg = this.profile(shop);
    const refs = [...(p.main || []), ...(p.detail || [])];
    if (!refs.length)
      throw new ExecutionError('invalid_product', '这个商品没有图片', 'edit_product');
    // 按原始槽位回填，不能先收远程图、后追加本地图：那会让主图和详情串位。
    const slots: Array<string | null> = new Array(refs.length).fill(null);
    const local: { index: number; name: string; mime: string; b64: string }[] = [];
    refs.forEach((ref, index) => {
      const asset = p.images?.[ref] as { url?: string } | undefined;
      const direct = /^https?:\/\//.test(ref)
        ? ref
        : asset && /^https?:\/\//.test(String(asset.url || ''))
          ? String(asset.url)
          : '';
      if (direct) {
        slots[index] = direct;
        return;
      }
      const file = this.imageFilePath(p, ref);
      if (!fs.existsSync(file))
        throw new ExecutionError('upload_uncertain', `找不到图片文件：${file}`, 'resources');
      const lower = file.toLowerCase();
      const buf = fs.readFileSync(file);
      // 先按扩展名判；扩展名不认识时按文件头判（项目里的素材库是按 sha256 存的无扩展名文件）
      let mime = cfg.upload.pngExt.some((e) => lower.endsWith(e.toLowerCase()))
        ? 'image/png'
        : cfg.upload.jpgExt.some((e) => lower.endsWith(e.toLowerCase()))
          ? 'image/jpeg'
          : '';
      if (!mime) {
        if (
          buf.length > 8 &&
          buf[0] === 0x89 &&
          buf[1] === 0x50 &&
          buf[2] === 0x4e &&
          buf[3] === 0x47
        )
          mime = 'image/png';
        else if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
      }
      if (!mime)
        throw new ExecutionError(
          'invalid_product',
          `抖店只收 ${[...cfg.upload.pngExt, ...cfg.upload.jpgExt].join('/')}：${path.basename(file)}（文件头也不是 PNG/JPEG）`,
          'edit_product',
        );
      local.push({ index, name: path.basename(file), mime, b64: buf.toString('base64') });
    });
    // 站点限制：一次最多 10 张，超了会回 10002「一次上传不可超过10张」→ 分批传
    const CHUNK = 10;
    for (let i = 0; i < local.length; i += CHUNK) {
      const batch = local.slice(i, i + CHUNK);
      context.guard();
      let r: { ok: boolean; urls?: string[]; text?: string; identity?: boolean } | undefined;
      // 上传偶发失败（网络/站点抖动）→ 同一批最多试 2 次，第二次前等一下让页面缓冲
      for (let i2 = 0; i2 < 2; i2++) {
        r = await this.bridge.eval<{
          ok: boolean;
          urls?: string[];
          text?: string;
          identity?: boolean;
        }>(
          '(' +
            dyPageUpload.toString() +
            ')(' +
            JSON.stringify({
              files: batch.map(({ name, mime, b64 }) => ({ name, mime, b64 })),
              origin: cfg.identity.origin,
              url: cfg.endpoints.upload,
              fieldName: cfg.upload.fieldName,
              extra: cfg.upload.extra,
            }) +
            ')',
        );
        if (r?.ok && r.urls?.length) break;
        if (r?.identity) break;
        await new Promise((res) => setTimeout(res, 1200));
      }
      if (!r?.ok || !r.urls?.length)
        throw new ExecutionError(
          r?.identity ? 'shop_changed' : 'upload_uncertain',
          `图片上传失败：第 ${i + 1}~${i + batch.length} 张（共 ${local.length}）${r?.text ? '（' + r.text + '）' : ''}`,
          r?.identity ? 'confirm_shop' : 'resources',
        );
      r.urls.forEach((url, index) => {
        const slot = batch[index]?.index;
        if (slot !== undefined) slots[slot] = url;
      });
    }
    const urls = slots.filter((url): url is string => Boolean(url));
    if (urls.length !== refs.length)
      throw new ExecutionError(
        'upload_uncertain',
        `图片只回填了 ${urls.length}/${refs.length} 张，主图和详情可能串位，不能继续保存`,
        'resources',
      );
    const mainCount = Math.min((p.main || []).length, cfg.images.maxMain);
    if (urls.slice(0, mainCount).length < cfg.images.minMain)
      throw new ExecutionError(
        'invalid_product',
        `主图至少 ${cfg.images.minMain} 张，当前 ${urls.slice(0, mainCount).length}（profile.images.minMain）`,
        'edit_product',
      );
    // 注意：这里不能截断成 maxMain —— 详情图也要用后面的 url，截断会把详情图整段丢掉
    return urls;
  }

  /**
   * 3:4 主图 / 白底图这类「额外槽位」：与主图一样，必须先把本地文件换成站点 URL。
   * 直接把本地路径写进节点，站点照样收下，但图是坏的（这是交接审计判错第 2 条）。
   */
  async uploadExtra(
    refs: string[],
    p: Product,
    context: ExecutionContext,
    shop?: Shop,
  ): Promise<string[]> {
    if (!refs.length) return [];
    const cfg = this.profile(shop);
    const slots: string[] = new Array(refs.length).fill('');
    const local: { index: number; name: string; mime: string; b64: string }[] = [];
    refs.forEach((ref, index) => {
      const asset = p.images?.[ref] as { url?: string; path?: string } | undefined;
      const direct = /^https?:\/\//.test(ref)
        ? ref
        : asset && /^https?:\/\//.test(String(asset.url || ''))
          ? String(asset.url)
          : '';
      if (direct) {
        slots[index] = direct;
        return;
      }
      const file = this.imageFilePath(p, ref);
      if (!fs.existsSync(file))
        throw new ExecutionError('upload_uncertain', `找不到图片文件：${file}`, 'resources');
      const lower = file.toLowerCase();
      const buf = fs.readFileSync(file);
      let mime = cfg.upload.pngExt.some((e) => lower.endsWith(e.toLowerCase()))
        ? 'image/png'
        : cfg.upload.jpgExt.some((e) => lower.endsWith(e.toLowerCase()))
          ? 'image/jpeg'
          : '';
      if (!mime) {
        if (
          buf.length > 8 &&
          buf[0] === 0x89 &&
          buf[1] === 0x50 &&
          buf[2] === 0x4e &&
          buf[3] === 0x47
        )
          mime = 'image/png';
        else if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
      }
      if (!mime)
        throw new ExecutionError(
          'invalid_product',
          `抖店只收 ${[...cfg.upload.pngExt, ...cfg.upload.jpgExt].join('/')}：${path.basename(file)}`,
          'edit_product',
        );
      local.push({ index, name: path.basename(file), mime, b64: buf.toString('base64') });
    });
    const CHUNK = 10;
    for (let i = 0; i < local.length; i += CHUNK) {
      const batch = local.slice(i, i + CHUNK);
      context.guard();
      const r = await this.bridge.eval<{
        ok: boolean;
        urls?: string[];
        text?: string;
        identity?: boolean;
      }>(
        '(' +
          dyPageUpload.toString() +
          ')(' +
          JSON.stringify({
            files: batch.map(({ name, mime, b64 }) => ({ name, mime, b64 })),
            origin: cfg.identity.origin,
            url: cfg.endpoints.upload,
            fieldName: cfg.upload.fieldName,
            extra: cfg.upload.extra,
          }) +
          ')',
      );
      if (!r?.ok || !r.urls?.length)
        throw new ExecutionError(
          r?.identity ? 'shop_changed' : 'upload_uncertain',
          `附加图片上传失败${r?.text ? '（' + r.text + '）' : ''}`,
          r?.identity ? 'confirm_shop' : 'resources',
        );
      r.urls.forEach((url, index) => {
        const slot = batch[index]?.index;
        if (slot !== undefined) slots[slot] = url;
      });
    }
    const urls = slots.filter((url) => Boolean(url));
    if (urls.length !== refs.length)
      throw new ExecutionError(
        'upload_uncertain',
        `附加图片只回填了 ${urls.length}/${refs.length} 张`,
        'resources',
      );
    return urls;
  }

  /** 把「整车及配件 > 汽车零配件 > 轮胎 > 乘用车轮胎」解析成叶子 id（同时返回整条 id 链，模板接口要用四个 cid） */
  async resolveCategory(
    shop: Shop,
    context: ExecutionContext,
    path: string[],
  ): Promise<{ leaf: string; ids: string[] }> {
    const cfg = this.profile(shop);
    const pinned = String(cfg.category.pinnedLeafId || '').trim();
    // pinnedLeafId 只固定叶子：仍按类目名字走一遍，拿完整四级 id 链。
    // 模板接口（到店安装）缺 second/third cid 时会 code 0 但列表为空，等于静默丢服务。
    if (pinned && !path.length)
      throw new ExecutionError(
        'invalid_product',
        '只有 pinnedLeafId 没有完整类目路径，无法证明当前店铺权限和父级链',
        'edit_product',
      );
    if (!path.length)
      throw new ExecutionError(
        'invalid_product',
        '商品没有类目路径，无法接口建草稿',
        'edit_product',
      );
    const norm = (s: string) =>
      cfg.category.exactName ? s.trim() : s.replace(/\s+/g, '').toLowerCase();
    let cid = '0';
    const ids: string[] = [];
    for (let i = 0; i < path.length; i++) {
      const { value } = await this.request<{ data?: DyCategory[] }>(
        this.url(shop, 'categories', cid),
        'GET',
        undefined,
        shop,
        context,
      );
      const list = value?.data || [];
      const hits = list.filter((c) => norm(dyCatName(c)) === norm(path[i]));
      if (!hits.length)
        throw new ExecutionError(
          'invalid_product',
          `类目第 ${i + 1} 级「${path[i]}」不在店铺可选类目里（该层共 ${list.length} 项：${list.map((c) => dyCatName(c)).join('、')}）`,
          'edit_product',
        );
      if (hits.length > 1)
        throw new ExecutionError(
          'invalid_product',
          `类目第 ${i + 1} 级「${path[i]}」有 ${hits.length} 个同名候选，不能自动选择`,
          'edit_product',
        );
      const hit = hits[0];
      if (hit.enable === 0)
        throw new ExecutionError(
          'invalid_product',
          `类目「${dyCatName(hit)}」未开通（enable=0），请先在后台申请`,
          'edit_product',
        );
      cid = dyCatId(hit);
      ids.push(cid);
    }
    // 最终节点必须由实时接口明确标注为叶子；不能只因路径走完就假定可发品。
    const { value: leafValue } = await this.request<{ data?: DyCategory[] }>(
      this.url(shop, 'categories', cid),
      'GET',
      undefined,
      shop,
      context,
    );
    const finalChildren = leafValue?.data || [];
    if (finalChildren.length)
      throw new ExecutionError(
        'invalid_product',
        `类目「${path[path.length - 1]}」仍有 ${finalChildren.length} 个子级，不是最终叶子`,
        'edit_product',
      );
    if (pinned && cid !== pinned)
      throw new ExecutionError(
        'invalid_product',
        `实时类目叶子 ${cid} 与 pinnedLeafId=${pinned} 不一致，拒绝拼接其他路径`,
        'edit_product',
      );
    return { leaf: cid, ids };
  }

  async schema(shop: Shop, context: ExecutionContext, leaf: string): Promise<DySchema> {
    const { value } = await this.request<{ data?: DySchema; code?: number; msg?: string }>(
      this.url(shop, 'schema', leaf),
      'GET',
      undefined,
      shop,
      context,
    );
    const data = (value as { data?: DySchema })?.data;
    if (!data?.model || !data.context)
      throw new ExecutionError(
        'platform_changed',
        `getSchema 未返回 model/context（${JSON.stringify(value).slice(0, 200)}）`,
        'inspect_form',
      );
    return data;
  }

  static boundShopId(shop: Pick<Shop, 'douyinShopId'>): string {
    const bound = String(shop.douyinShopId || '').trim();
    if (!/^\d{1,20}$/.test(bound)) throw Error('店铺还没有绑定抖店店铺编号，请先完成登录核对');
    return bound;
  }

  async verifyBoundShop(shop: Shop): Promise<string> {
    const bound = DouyinApiDraft.boundShopId(shop);
    const observed = await this.probeShopId(shop);
    if (observed !== bound) throw Error('浏览器当前登录的是其他抖店，请切换到所选店铺后重试');
    return bound;
  }

  /**
   * 只读身份探针：不建商品、不上传图片，用当前店第一个可用叶子类目取
   * getSchema.context.shop_id。首次绑定和每次执行前复核都用它。
   */
  async probeShopId(shop: Shop): Promise<string> {
    const context: ExecutionContext = {
      patch: () => {},
      step: async (_name, work) => work(),
      guard: () => {},
    };
    const leaf = await this.firstLeafCategory(shop, context);
    const schema = await this.schema(shop, context, leaf);
    const shopId = String(schema.context?.shop_id || '').trim();
    if (!/^\d{1,20}$/.test(shopId))
      throw new ExecutionError(
        'platform_changed',
        `getSchema 没有返回可用的 shop_id（${JSON.stringify(schema.context).slice(0, 200)}）`,
        'inspect_form',
      );
    this.shopIdCache = shopId;
    return shopId;
  }

  /** 当前店可用的第一个叶子类目；只用于身份探针，不用于正式商品。 */
  private async firstLeafCategory(shop: Shop, context: ExecutionContext): Promise<string> {
    const cfg = this.profile(shop);
    if (cfg.category.pinnedLeafId) return String(cfg.category.pinnedLeafId);
    let cid = '0';
    for (let depth = 0; depth < 6; depth += 1) {
      const { value } = await this.request<{ data?: DyCategory[] }>(
        this.url(shop, 'categories', cid),
        'GET',
        undefined,
        shop,
        context,
      );
      const list = (value?.data || []).filter((c) => c.enable !== 0);
      if (!list.length) break;
      const leaf = list.find((c) => c.is_leaf === true);
      const next = leaf || list[0];
      cid = dyCatId(next);
      if (leaf) return cid;
    }
    if (cid === '0')
      throw new ExecutionError(
        'platform_changed',
        '读不到店铺可用类目，无法读取 shop_id',
        'confirm_shop',
      );
    return cid;
  }

  /** 配置 × 服务端 schema 交叉校验：不通过就不动手（避免白建一条错草稿） */
  checkProfile(shop: Shop | undefined, schema?: DySchema): void {
    const cfg = this.profile(shop);
    const res = validateProfile(
      cfg,
      schema ? { model: schema.model as Record<string, unknown> } : undefined,
    );
    if (res.errors.length)
      throw new ExecutionError(
        'invalid_product',
        '抖店配置未通过校验：' + res.errors.join('；'),
        'edit_product',
        true,
        {
          profileErrors: res.errors,
        },
      );
    return;
  }

  /**
   * 到店安装模板接口要的 properties：prop_id → { property_name, values:[{value_id:number, value_name}] }
   * 注意 value_id 必须是 int64（字符串会被 Go 侧拒绝），所以从 schema 的 options 里取数字 id，
   * 自由文本属性用 0。
   */
  /** 抖店 options 的键名在不同接口下不一致（value_id/value_name 或 value/label），统一取值 */
  private optId(o: unknown): string {
    const r = o as Record<string, unknown> | undefined;
    return String((r?.value_id ?? r?.value ?? '') as string | number);
  }
  private optName(o: unknown): string {
    const r = o as Record<string, unknown> | undefined;
    return String((r?.value_name ?? r?.label ?? r?.name ?? '') as string | number);
  }
  /** 品牌选项还带 additions.brand_cn_name（选项叫 Dunlop/邓禄普时，中文名在这里） */
  private brandCn(o: unknown): string {
    const r = o as Record<string, unknown> | undefined;
    const add = (r?.additions as Record<string, unknown> | undefined) || {};
    return String(add.brand_cn_name || '');
  }

  /**
   * 品牌解析唯一入口：预检（上传素材前）与 buildBody 组包都走这里。
   * 抖店品牌是类目属性里的「品牌」项，必须写 value_id；只写名字等于没选。
   * 返回唯一命中；以下情况抛 invalid_product：
   * - 必填但文本为空
   * - 没有候选 / 候选全部没有 value_id
   * - 命中多个候选（含别名/斜杠两侧同时命中，不能自动猜选）
   */
  private resolveBrand(
    schema: DySchema,
    brandText: string,
    cfg?: DouyinProfile,
  ): { propId: string; propertyName: string; valueId: number; valueName: string } | null {
    const items = (schema.model.category_properties?.items as unknown as DyField[]) || [];
    const name = (it: DyField) => String(it.property_name || it.label || '');
    const brandItem = items.find((it) => /品牌/.test(name(it)));
    const text = String(brandText || '').trim();
    if (!brandItem) return null;
    if (!text) {
      if (brandItem.required === true)
        throw new ExecutionError(
          'invalid_product',
          '当前类目要求填写商品品牌，请先填写品牌后再创建草稿。',
          'edit_product',
        );
      return null;
    }
    const propId = String(brandItem.property_id || (brandItem as Record<string, unknown>).id || '');
    if (!propId)
      throw new ExecutionError(
        'invalid_product',
        '类目属性「品牌」没有 prop_id，无法写入',
        'edit_product',
      );
    const opts = (brandItem.options || []) as { value_id: string | number; value_name: string }[];
    // 显式兜底：运营在 profile 里配了 brandValueId（自己从后台确认过的业务 ID）时，
    // 即使 schema 没返回候选也照写。这是「人工确认过的 ID」，不是猜。
    const explicit = String(cfg?.attributes?.brandValueId || '').trim();
    if (explicit) {
      const id = Number(explicit);
      if (!Number.isFinite(id) || id <= 0)
        throw new ExecutionError(
          'invalid_product',
          `attributes.brandValueId「${explicit}」不是有效的品牌业务 ID`,
          'edit_product',
        );
      const hit = opts.find((o) => Number(this.optId(o)) === id);
      return {
        propId,
        propertyName: name(brandItem) || '品牌',
        valueId: id,
        valueName: hit ? this.optName(hit) : text,
      };
    }
    const want = text.replace(/[\s\u3000%％．。]/g, '').toLowerCase();
    const parts = want.split('/').filter((x) => x.length > 1);
    const candidateGroups = [
      opts.filter((o) => this.optName(o) === text),
      opts.filter(
        (o) =>
          this.optName(o)
            .replace(/[\s\u3000%％．。]/g, '')
            .toLowerCase() === want,
      ),
      opts.filter(
        (o) =>
          this.brandCn(o) &&
          this.brandCn(o)
            .replace(/[\s\u3000%％．。]/g, '')
            .toLowerCase() === want,
      ),
      opts.filter((o) =>
        this.optName(o)
          .replace(/[\s\u3000%％．。]/g, '')
          .toLowerCase()
          .split('/')
          .includes(want),
      ),
      opts.filter((o) =>
        parts.includes(
          this.optName(o)
            .replace(/[\s\u3000%％．。]/g, '')
            .toLowerCase(),
        ),
      ),
    ];
    const matches = candidateGroups.find((group) => group.length) || [];
    if (!matches.length || !Number(this.optId(matches[0])))
      throw new ExecutionError(
        'invalid_product',
        `品牌「${text}」不在该类目的授权品牌里，或当前 schema 未返回有效候选。可填：${
          opts
            .slice(0, 12)
            .map((o) => this.optName(o))
            .join('、') || '(当前 schema 未返回候选)'
        }${opts.length > 12 ? ` …（共 ${opts.length} 个）` : ''}`,
        'edit_product',
      );
    if (matches.length !== 1)
      throw new ExecutionError(
        'invalid_product',
        `品牌「${text}」匹配到多个授权候选，不能自动猜选：${matches
          .slice(0, 12)
          .map((o) => this.optName(o))
          .join('、')}`,
        'edit_product',
      );
    const hit = matches[0];
    return {
      propId,
      propertyName: name(brandItem) || '品牌',
      valueId: Number(this.optId(hit)),
      valueName: this.optName(hit),
    };
  }

  buildProperties(
    schema: DySchema,
    attributes: Record<string, string>,
    cfg: DouyinProfile = this.profile(),
    brand = '',
  ): Record<string, { property_name: string; values: { value_id: number; value_name: string }[] }> {
    const items = (schema.model.category_properties?.items as unknown as DyField[]) || [];
    const ignored = new Set(cfg.attributes.ignoreLabels);
    const out: Record<
      string,
      { property_name: string; values: { value_id: number; value_name: string }[] }
    > = {};
    const name = (it: DyField) => String(it.property_name || it.label || '');
    for (const [label, raw] of Object.entries(attributes || {})) {
      if (ignored.has(label)) continue;
      const item =
        items.find((it) => name(it) === label) ||
        (cfg.attributes.match === 'contains'
          ? items.find((it) => name(it).includes(label))
          : undefined);
      if (!item) continue;
      const propId = String(item.property_id || (item as Record<string, unknown>).id || '');
      if (!propId) continue;
      // 品牌必须统一走下方的授权候选解析，不能在通用分支退化为 value_id=0。
      if (/品牌/.test(name(item))) continue;
      const opts = (item.options || []) as { value_id: string | number; value_name: string }[];
      const hit = opts.find((o) => this.optName(o) === String(raw));
      out[propId] = {
        property_name: name(item) || label,
        values: [
          {
            value_id: hit ? Number(hit.value_id) || 0 : 0,
            value_name: hit ? this.optName(hit) : String(raw),
          },
        ],
      };
    }
    // 品牌：抖店把它放在类目属性里，值必须是选项 value_id（只写名字等于没选）。
    // 此处位于 uploadImages 前；必填但没品牌、候选为空或多候选都在这里先停，不能留下无用上传物。
    // 解析逻辑统一在 resolveBrand，组包侧不保留第二套匹配。
    const resolvedBrand = this.resolveBrand(schema, brand, cfg);
    if (resolvedBrand && !out[resolvedBrand.propId]) {
      out[resolvedBrand.propId] = {
        property_name: resolvedBrand.propertyName,
        values: [{ value_id: resolvedBrand.valueId, value_name: resolvedBrand.valueName }],
      };
    }
    return out;
  }

  /**
   * measure 型属性的**节点原生形态**：{"<propId>":[{"template_id":172,"values":[{"module_id":422,
   * "prefix":"","suffix":"","value":"15","unit_id":45,"unit_name":"英寸"}]}]}
   *
   * 用 {value,unit,unit_name} 这种「看起来更自然」的形状会被站点判「组件数据解析失败」，
   * 而且检查面板仍报「该项为必填」。所以这里必须按站点自己的 value_modules 结构拼。
   */
  buildMeasures(
    schema: DySchema,
    attributes: Record<string, string>,
    cfg: DouyinProfile = this.profile(),
  ): Record<string, unknown[]> {
    const items = (schema.model.category_properties?.items as unknown as DyField[]) || [];
    const out: Record<string, unknown[]> = {};
    const name = (it: DyField) => String(it.property_name || it.label || '');
    for (const [label, raw] of Object.entries(attributes || {})) {
      if (!String(raw || '').trim()) continue;
      const item =
        items.find((it) => name(it) === label) ||
        (cfg.attributes.match === 'contains'
          ? items.find((it) => name(it).includes(label))
          : undefined);
      if (!item) continue;
      const add = (item.additions || {}) as Record<string, unknown>;
      if (String(add.ui_type || '') !== 'measure') continue;
      const propId = String((item as Record<string, unknown>).id || item.property_id || '');
      if (!propId) continue;
      const templates = (add.measure_templates as Array<Record<string, unknown>>) || [];
      const tpl = templates[0];
      if (!tpl) continue;
      const modules = (tpl.value_modules as Array<Record<string, unknown>>) || [];
      const values = modules.map((vm) => {
        const units = (vm.unit_options as Array<{ label?: string; value?: number }>) || [];
        const unit = units[0] || {};
        return {
          module_id: Number(vm.module_id || 0),
          prefix: String(vm.prefix || ''),
          suffix: String(vm.suffix || ''),
          value: String(raw).replace(/[^\d.]/g, '') || String(raw),
          unit_id: Number(unit.value || 0),
          unit_name: String(unit.label || ''),
        };
      });
      out[propId] = [{ template_id: Number(tpl.template_id || 0), values }];
    }
    return out;
  }

  async templates(
    shop: Shop,
    context: ExecutionContext,
    opts: {
      leaf: string;
      categoryPath: string[];
      /** 类目 id 链（四级），模板接口缺了 cid 会静默返回空列表 */
      categoryIds?: string[];
      skus: Product['skus'];
      properties: Record<
        string,
        { property_name: string; values: { value_id: number; value_name: string }[] }
      >;
      shopId?: string;
    },
  ): Promise<DyTemplate[]> {
    const cfg = this.profile(shop);
    const ids = (opts.categoryIds || []).filter(Boolean);
    if (opts.categoryIds && ids.length === 1)
      throw new ExecutionError(
        'invalid_product',
        '只拿到叶子类目 id，查不到到店安装模板：模板接口需要完整四级 cid。请把类目写成完整路径（如 整车及配件 > 汽车零配件 > 轮胎 > 乘用车轮胎），不要只配 pinnedLeafId。',
        'edit_product',
      );
    const body = {
      privilege_code_list: [cfg.services.privilegeCode],
      shop_id: Number(opts.shopId || this.shopId(shop) || 0),
      product_param: {
        sku_specifications: {
          sku_property_items: opts.skus.map((s) => ({
            sku_id: '',
            data: [
              { key: 'spec', value: s.spec || cfg.sku.fallbackSpecName },
              { key: 'price', value: this.priceOf(s, cfg) },
            ],
            stashed_data: '',
          })),
          header: [
            { title: 'SKU价格（¥）', key: 'price' },
            { title: '商家编码', key: 'code' },
          ],
        },
        category_item_info: {
          category_leaf_id: Number(opts.leaf),
          first_cid: Number(ids[0] || opts.leaf),
          first_cname: opts.categoryPath[0] || '',
          second_cid: Number(ids[1] || 0),
          second_cname: opts.categoryPath[1] || '',
          third_cid: Number(ids[2] || 0),
          third_cname: opts.categoryPath[2] || '',
          fourth_cid: Number(ids[3] || opts.leaf),
          fourth_cname: opts.categoryPath[3] || '',
        },
        properties: opts.properties,
      },
    };
    const { value } = await this.request<{
      data?: {
        available_template_map?: Record<
          string,
          { available_template_detail_list?: DyTemplateRaw[] }
        >;
      };
    }>(cfg.endpoints.templates, 'POST', body, shop, context);
    const map = value?.data?.available_template_map || {};
    const raw = map[cfg.services.privilegeCode]?.available_template_detail_list || [];
    return raw.map((x) => {
      const info = x.template_info || {};
      const skuInfo = x.service_property_data?.sku_property_info || x.sku_property_info;
      // 真实形状：sku_property_info.header[] 里前 3 项是 sku_id/sku_price/sku_code，
      // 后面的才是模板要求的属性（key=prop_id，选项在 optional_item_list）
      const header = (x.service_property_data?.sku_property_info?.header ||
        []) as DyTemplateHeader[];
      const reserved = ['sku_id', 'sku_price', 'sku_code'];
      const props: DyTemplateProp[] = header
        .filter((h) => h && h.key && !reserved.includes(String(h.key)))
        .map((h) => ({
          key: String(h.key),
          prop_name: String(h.title || h.key),
          attribute_type: Number(h.attribute_type ?? 4),
          options: (h.optional_item_list || []).map((o) => ({
            value_id: o.value_id,
            value_name: o.value_name,
          })),
        }));
      return {
        template_id: String(info.template_id ?? x.template_id ?? ''),
        template_name: String(info.template_name ?? x.template_name ?? ''),
        template_info: info,
        props,
        sku_property_info: skuInfo,
      } as DyTemplate;
    });
  }

  private priceOf(sku: Product['skus'][number], cfg: DouyinProfile): string {
    const raw = cfg.sku.priceSource === 'group' ? sku.group : sku.single;
    const n = parseDouyinQuantity(raw, '价格');
    if (!Number.isFinite(n) || n <= 0) return '0';
    return n.toFixed(cfg.sku.priceDecimals);
  }

  private stockOf(sku: Product['skus'][number], cfg: DouyinProfile, title: string): number {
    const parsed = parseDouyinQuantity(sku.stock, '库存');
    const stock = Number.isFinite(parsed) ? parsed : cfg.sku.defaultStock;
    if (!Number.isInteger(stock))
      throw new ExecutionError(
        'invalid_product',
        `「${title}」的库存必须是整数，当前填的是「${String(sku.stock ?? '')}」`,
        'edit_product',
      );
    if (stock <= 0 && !cfg.sku.zeroStockAllowed)
      throw new ExecutionError(
        'invalid_product',
        `「${title}」有 SKU 库存为 ${stock}，而配置要求零库存不允许建草稿（profile.sku.zeroStockAllowed）`,
        'edit_product',
      );
    return stock;
  }

  /** shop_id 只从 getSchema 的 context 里取（不用页面 DOM，也不用猜） */
  private shopId(shop: Shop | undefined, schema?: DySchema): string {
    const fromSchema = String(schema?.context.shop_id || '');
    if (fromSchema) this.shopIdCache = fromSchema;
    if (this.shopIdCache) return this.shopIdCache;
    void this.profile(shop);
    throw new ExecutionError(
      'platform_changed',
      '取不到 shop_id：请先跑 form 步骤拿 getSchema（到店安装模板需要它）',
      'inspect_form',
    );
  }

  /**
   * 资料里的「7天无理由退货」（是/否）→ after_sale 节点值。
   * 实测：勾选是 {option_id:'7-3', selected:true}；取消勾选是 {option_id:null, selected:false}。
   * 返回 null 表示资料没填，交给站点默认（不替商家做决定）。
   */
  private afterSaleValue(sevenDay: unknown, cfg: DouyinProfile): Record<string, unknown> | null {
    const text = String(sevenDay ?? '').trim();
    if (!text) return null;
    const yes = /^(是|支持|y|yes|true|1)$/i.test(text);
    const no = /^(否|不支持|n|no|false|0)$/i.test(text);
    if (!yes && !no)
      throw new ExecutionError(
        'invalid_product',
        `「7天无理由退货」只能填 是 或 否，当前是「${text}」`,
        'edit_product',
      );
    return {
      quality_problem_return: { option_id: null, selected: true },
      supply_day_return_selector: yes
        ? { option_id: cfg.save.sevenDayOptionId || '7-3', selected: true }
        : { option_id: null, selected: false },
    };
  }

  /** 组装 addWithSchema / editWithSchema 的 body */
  buildBody(input: {
    product: Product;
    leaf: string;
    categoryPath: string[];
    /** 类目 id 链（四级）：goods_category 要同时给 cid 与 cname */
    categoryIds?: string[];
    /** 执行链必须传当前店铺配置；保留可选是为了兼容纯组包单测。 */
    profile?: DouyinProfile;
    categoryPlugin?: DouyinCategoryPlugin;
    schema: DySchema;
    productId?: string;
    imageUrls: string[];
    storeInstallation?: {
      templateId?: string;
      skuProps?: Record<string, string>;
      template?: DyTemplate;
    };
  }): Record<string, unknown> {
    const { product: p, schema, leaf, imageUrls } = input;
    // execute 路径必须传 profile，纯函数组包测试保留默认 profile 兼容。
    const cfg = input.profile || DOUYIN_PROFILE_DEFAULTS;
    const model: Record<string, DyField> = JSON.parse(JSON.stringify(DOUYIN_MODEL_DEFAULTS));
    const unified = (v: unknown) => ({ value: v });
    // direct 模式和 site 模式必须用同一套销售设置；site 在 extraFields 里写，
    // direct 这里不写就会退回模型默认值（例如发货时效/库存计数）。
    const sale = (p as { sale?: Record<string, unknown> }).sale || {};
    for (const key of [
      'presell_type',
      'delivery_delay_day',
      'reduce_type',
      'max_buy_num',
      'start_sale_type',
      'reference_price_enable',
    ]) {
      const value = sale[key];
      if (value !== undefined && value !== null && String(value).trim() !== '')
        model[key] = unified(value);
    }
    if (sale.freight_id !== undefined && sale.freight_id !== null && String(sale.freight_id).trim())
      model.freight_id = unified(String(sale.freight_id));
    // 「7天无理由退货」是资料模板里的 是/否 字段（importer 落到 services.sevenDay）。
    // 是：selected true + option_id 7-3；否：selected false + option_id null（实测：取消勾选就是这个形状）。
    const afterSale = this.afterSaleValue(p.services?.sevenDay, cfg);
    if (afterSale) model.after_sale = unified(afterSale);

    // 标题：区间、前后缀、短标题都由配置决定
    const rawTitle = String(p.title || '').trim();
    const title = (cfg.title.prefix + rawTitle + cfg.title.suffix).trim();
    if (title.length < cfg.title.min)
      throw new ExecutionError(
        'invalid_product',
        `抖店标题至少 ${cfg.title.min} 个字符，当前 ${title.length}：${title}`,
        'edit_product',
      );
    model.title = unified(title.slice(0, cfg.title.max));
    model.title_prefix = unified(cfg.title.prefix);
    model.title_suffix = unified(cfg.title.suffix);
    model.short_product_name = unified(rawTitle.slice(0, cfg.title.shortMax));

    if (imageUrls.length < cfg.images.minMain)
      throw new ExecutionError(
        'invalid_product',
        `主图至少 ${cfg.images.minMain} 张，当前 ${imageUrls.length}（profile.images.minMain）`,
        'edit_product',
      );
    const mainCount = Math.min((p.main || []).length, cfg.images.maxMain);
    const main = imageUrls.slice(0, mainCount);
    model.pic = unified(main.map((url) => ({ url })));
    model.white_background_pic = unified([]);
    // 详情图只放「detail」那部分（main 是主图槽位，别重复塞进详情）；
    // 一张详情图都没有时留空，站点自己会用首图生成一张占位详情图。
    const detailUrls = imageUrls.slice(mainCount);
    model.description = unified(
      detailUrls.map((u) => cfg.images.descriptionWrap.replace('{url}', u)).join(''),
    );

    // 类目：叶子 id + 四级名称
    const cats = schema.model.goods_category?.value as Record<string, unknown> | undefined;
    model.goods_category = unified({
      ...(cats || {}),
      category_leaf_id: Number(leaf),
      ...(input.categoryIds && input.categoryIds.length === 4
        ? {
            first_cid: Number(input.categoryIds[0]),
            second_cid: Number(input.categoryIds[1]),
            third_cid: Number(input.categoryIds[2]),
            fourth_cid: Number(input.categoryIds[3]),
          }
        : {}),
      first_cname: input.categoryPath[0] || '',
      second_cname: input.categoryPath[1] || '',
      third_cname: input.categoryPath[2] || '',
      fourth_cname: input.categoryPath[3] || '',
      fourth_cid: Number(leaf),
    });

    // 类目属性：按标签找 prop_id，再按值找 option 的 value_id
    const items = (schema.model.category_properties?.items as unknown as DyField[]) || [];
    const ignored = new Set(cfg.attributes.ignoreLabels);
    const props: Record<string, { value_id: string; value_name: string }[]> = {};
    const missed: string[] = [];
    const propIdOf = (item: DyField) =>
      String(item.property_id || (item as Record<string, unknown>).id || '');
    for (const [label, value] of Object.entries(p.attributes || {})) {
      if (ignored.has(label)) continue;
      const byName = (it: DyField) => String(it.property_name || it.label || '');
      // 先精确、再包含，两步都必须唯一：同名字段/包含多个字段时停手，
      // 不能默默写进第一个（写错属性比不写更难发现）。
      const exact = items.filter((it) => byName(it) === label);
      if (exact.length > 1)
        throw new ExecutionError(
          'invalid_product',
          `类目属性「${label}」在后台有 ${exact.length} 个同名字段（${exact
            .slice(0, 5)
            .map((it) => propIdOf(it))
            .join('、')}），无法确定写哪个，请在后台确认后改成唯一名称`,
          'edit_product',
        );
      let item: DyField | undefined = exact[0];
      if (!item && cfg.attributes.match === 'contains') {
        const loose = items.filter((it) => byName(it).includes(label));
        if (loose.length > 1)
          throw new ExecutionError(
            'invalid_product',
            `类目属性「${label}」模糊匹配到 ${loose.length} 个字段（${loose
              .slice(0, 5)
              .map(byName)
              .join('、')}），请写完整名称`,
            'edit_product',
          );
        item = loose[0];
      }
      if (!item) {
        // 模板是所有类目通用的，会出现「属性名不属于当前类目」的行（如泡脚桶遗留的材质）。
        // 这类不算错误：跳过并记一行日志，免得整批失败；但值填错（属性存在、值不在选项里）仍然报错。
        if (missed.length < 20) missed.push(label);
        continue;
      }
      // 品牌只允许通过下方的授权候选解析，禁止通用属性分支写 value_id=0。
      if (/品牌/.test(byName(item))) continue;
      const propId = propIdOf(item);
      if (!propId)
        throw new ExecutionError(
          'invalid_product',
          `类目属性「${label}」没有 prop_id，无法写入`,
          'edit_product',
        );
      const opts = (item.options || []) as { value_id: string | number; value_name: string }[];
      // 单个值 → 后台选项：先精确，再归一化，再纯数字近似（型号 215/55R17 这种）。
      const pick = (text: string) => matchAttributeOption(opts, text);
      // 有些属性后台只给一个「商家自定义」选项，意思就是这段文字由商家自己写
      // （3C证书编号、胎面宽度、生产企业名称这类），不能按选项名匹配，直接走文本路径。
      const uiType = String(
        ((item as Record<string, unknown>).additions as Record<string, unknown> | undefined)
          ?.ui_type || '',
      );
      const onlyCustom =
        (opts.length === 1 && /自定义/.test(this.optName(opts[0]))) || uiType === 'text';
      const rawValue = String(value).trim();
      // 多选属性（适配车型、适用型号这类）导出时用「、」拼在一起，这里拆开逐个解析；
      // 有一个解析不出来就整条报错，绝不只写进去一部分。
      const parts = splitAttributeValues(rawValue);
      const picked = parts.map((part) => ({ part, hit: pick(part) }));
      if (!onlyCustom && picked.length > 1 && picked.every((one) => one.hit)) {
        props[propId] = picked.map((one) => ({
          value_id: this.optId(one.hit!),
          value_name: this.optName(one.hit!),
        }));
        continue;
      }
      const hit = pick(rawValue);
      if (!hit && opts.length && !onlyCustom)
        throw new ExecutionError(
          'invalid_product',
          `类目属性「${label}」的值「${picked
            .filter((one) => !one.hit)
            .map((one) => one.part)
            .join('、')}」不在后台选项里。可填：${opts
            .slice(0, 12)
            .map((o) => this.optName(o))
            .join('、')}${opts.length > 12 ? ` …（共 ${opts.length} 个）` : ''}`,
          'edit_product',
        );
      props[propId] = [
        hit
          ? { value_id: this.optId(hit), value_name: this.optName(hit) }
          : { value_id: cfg.attributes.textValueId, value_name: rawValue },
      ];
    }
    // 品牌在抖店不是独立节点，而是类目属性里的「品牌」项（要写 value_id，只写名字不算选中）。
    // 解析统一走 resolveBrand；这里只负责把唯一命中落进节点，不再自己匹配候选。
    const brandText = String(p.brand || '').trim();
    if (brandText) {
      const resolved = this.resolveBrand(schema, brandText, cfg);
      if (resolved && !props[resolved.propId])
        props[resolved.propId] = [
          { value_id: String(resolved.valueId), value_name: resolved.valueName },
        ];
      else if (!resolved)
        console.warn(`[douyin] 当前类目没有「品牌」属性，品牌「${brandText}」未写入`);
    }
    model.category_properties = unified(props);
    this.lastSkippedAttributes = missed.slice();
    if (missed.length)
      console.warn(
        `[douyin] 当前类目没有这些属性，已跳过：${missed.join('、')}（写了值但类目不需要）`,
      );

    // SKU：维度、数量、价格、库存全部走配置
    const skus = p.skus?.length
      ? p.skus
      : [
          {
            spec: cfg.sku.fallbackSpecName,
            group: '0',
            single: '0',
            stock: String(cfg.sku.defaultStock),
          } as Product['skus'][number],
        ];
    if (skus.length > cfg.sku.maxCount)
      throw new ExecutionError(
        'invalid_product',
        `这件商品有 ${skus.length} 个规格，抖店当前只支持 ${cfg.sku.maxCount} 个（配置 profile.sku.maxCount）。` +
          `两条路：① 把资料里只保留 1 个主规格（多规格自动填写还没校准，宁可停下也不写错价格）；` +
          `② 先在抖店后台手动把多规格草稿建好，再用软件补标题/图片/详情。`,
        'edit_product',
      );
    const dims: string[] = [];
    for (const s of skus)
      for (const o of s.options || []) if (o?.name && !dims.includes(o.name)) dims.push(o.name);
    if (dims.length > cfg.sku.maxDims)
      throw new ExecutionError(
        'invalid_product',
        `规格维度有 ${dims.length} 个（${dims.join('、')}），抖店当前只支持 ${cfg.sku.maxDims} 个维度（profile.sku.maxDims）——多维矩阵还没校准。` +
          `请先在抖店后台手动建好多维规格，或把资料改成单一维度。`,
        'edit_product',
      );

    const now = Date.now();
    const specName = dims[0] || cfg.sku.fallbackSpecName;
    const valueOf = (s: Product['skus'][number]): string => {
      const hit = (s.options || []).find((o) => o.name === specName);
      return hit ? String(hit.value) : String(s.spec || cfg.sku.fallbackSpecName);
    };
    const specValues = skus.map((s, i) => ({
      id: String(now) + String(1000 + i),
      name: valueOf(s),
    }));
    model.spec_detail = unified([
      { id: String(now) + '2', is_default: true, name: specName, spec_values: specValues },
    ]);

    const serviceProps = input.storeInstallation?.skuProps;
    // 乘用车轮胎尺寸按每条 SKU 的轮网直径自动分档（15及以下 / 16-17 / 18-19 / 20及以上）
    const sizePropId = cfg.services.sizeByRim ? String(cfg.services.sizeProp || '') : '';
    model.sku_detail = unified(
      skus.map((s, i) => {
        // spec_model_code 是「规格编码」，不是规格值；规格值可以很长（如轮胎全称），
        // 直接塞进编码会被后台以「规格型号限 30 字/不能含反斜杠」拒绝。
        // 后台这一列叫「商家编码」，选填：填了按填的写，留空就空着，不拿商品资料的商品编码顶替。
        const specCode = String(s.code || '').trim();
        if (specCode.length > 30 || /[\\\t\r\n]/.test(specCode))
          throw new ExecutionError(
            'invalid_product',
            `规格「${valueOf(s).slice(0, 20)}」的商品编码「${specCode.slice(0, 40)}」不合法：最多 30 字，不能含反斜杠、制表符、回车或换行`,
            'edit_product',
          );
        const row: Record<string, unknown> = {
          id: 'dy' + String(now) + 's' + i,
          sku_id: 'dy' + String(now) + 'k' + i,
          price: this.priceOf(s, cfg),
          self_sell_stock: this.stockOf(s, cfg, String(p.title || '')),
          stock_info: {
            stock_num: this.stockOf(s, cfg, String(p.title || '')),
            stock_inc_num: 0,
            use_cargo_stock: false,
          },
          reserved_stock_info: {
            channel_stock_detail: [],
            channel_stock_num: null,
            promotion_stock_num: null,
          },
          spec_detail_ids: [specValues[i].id],
          spec_model_code: specCode,
          // 「商家编码 / ERP 编码」：页面这一列写的就是 SKU 行的 code（实测：在页面里手填后
          // 节点变成 sku_detail[0].code = 填的值）。Excel 来源是规格清单的「规格编码」列；
          // 单规格商品留空时用商品编码兜底，和 spec_model_code 保持一致。
          code: specCode,
          sku_status: true,
          supplier_id: '',
          brand_country: null,
          cargo_related_cmpu: null,
          cb_wares_info: null,
          customs_report_info: null,
          shop_warehouse: null,
          source_country: null,
          source_product: null,
        };
        if (serviceProps && Object.keys(serviceProps).length) {
          const decls = input.storeInstallation?.template?.props || [];
          // 每条 SKU 属于自己的服务属性：先拷贝全局值，再按规格串覆盖尺寸档
          const rowProps: Record<string, string> = { ...serviceProps };
          if (sizePropId && input.categoryPlugin?.id === 'tire' && cfg.services.sizeByRim) {
            const bucket = sizeBucketFromSpec(valueOf(s));
            if (bucket) rowProps[sizePropId] = bucket;
            else if (!rowProps[sizePropId])
              throw new ExecutionError(
                'invalid_product',
                `SKU「${valueOf(s)}」解析不出轮网直径，无法填到店安装的尺寸属性（${sizePropId}）；可把 services.sizeByRim 设 false 并固定 skuProps`,
                'edit_product',
              );
          }
          const data = Object.entries(rowProps).map(([prop_id, prop_value]) => {
            const decl = decls.find((d) => String(d.key) === prop_id);
            const opt = decl?.options.find(
              (o) => this.optName(o) === prop_value || String(o.value_id) === prop_value,
            );
            if (!decl || !opt)
              throw new ExecutionError(
                'invalid_product',
                `到店安装属性 ${prop_id} 的值「${prop_value}」不在模板选项里（可选：${(decl?.options || []).map((o) => o.value_name).join('、') || '无'}）`,
                'edit_product',
              );
            return {
              prop_id,
              prop_name: decl.prop_name,
              prop_value: String(opt.value_name),
              attribute_type: decl.attribute_type,
              value_id: Number(opt.value_id),
            };
          });
          row.service_pricing_prop = JSON.stringify({ data });
        } else {
          row.service_pricing_prop = '';
        }
        return row;
      }),
    );

    // 到店安装：模板 id 落在 privilege_service，SKU 属性落在 service_pricing_prop
    const inst = input.storeInstallation;
    const tplId = inst?.templateId || (inst?.template ? String(inst.template.template_id) : '');
    model.privilege_service = unified({
      [`privilege#${cfg.services.privilegeCode}`]: tplId
        ? { selected: true, option_id: tplId }
        : { option_id: '', selected: false },
    });

    // 上下文形状必须和站点自己发的一模一样（差分结论）：
    // ① schema.context 带 gray_components（站点 17 键）② 顶层 context 不带 gray_components（16 键）
    // ③ feature 里必须有 session_publish_id / min_sku_price ④ operation_list 必须是数组
    // ⑤ 新建时顶层不带 product_id（只有编辑才带）
    const skuValues =
      (model.sku_detail as { value?: { price?: unknown }[] } | undefined)?.value || [];
    const prices = skuValues
      .map((s) => Number(String(s?.price ?? '').replace(/[^\d.]/g, '')))
      .filter((n) => Number.isFinite(n) && n > 0);
    const minPrice = prices.length ? Math.min(...prices) : 0;

    const baseFeature = {
      can_use_new_step_mode: cfg.save.newStepMode,
      not_first_render: cfg.save.notFirstRender,
      session_data: cfg.save.sessionData,
      session_publish_id:
        String(schema.context?.shop_id || '') + String(Date.now()).padStart(15, '0').slice(-15),
      min_sku_price: minPrice ? String(Math.round(minPrice * 100)) : '0',
    };
    const schemaContext: Record<string, unknown> = {
      ...schema.context,
      category_id: leaf,
      product_id: input.productId || '0',
      feature: { ...baseFeature, ...((schema.context?.feature as Record<string, unknown>) || {}) },
      operation_list:
        Array.isArray(schema.context?.operation_list) && schema.context.operation_list.length
          ? schema.context.operation_list
          : cfg.save.operationList,
    };
    const topContext: Record<string, unknown> = { ...schemaContext };
    delete topContext.gray_components;

    const out: Record<string, unknown> = {
      schema: { context: schemaContext, model },
      category_id: leaf,
      context: topContext,
      pass_through_extra: {},
      request_extra: {},
      check_status: cfg.save.checkStatus,
      session: {},
      appid: cfg.save.appid,
    };
    if (input.productId) out.product_id = input.productId;
    return out;
  }

  async execute(
    t: Task,
    shop: Shop,
    context: ExecutionContext,
    options: DouyinSaveRecoveryOptions = {},
  ): Promise<void> {
    const p = t.productSnapshot;
    if (!p) throw new ExecutionError('invalid_product', '任务里没有商品快照', 'edit_product');
    const cfg = this.profile(shop);

    // 属性补全：标题/规格串里能确定的（型号/规格/扁平比/轮网直径/负荷指数/速度级别）自动填，
    // 人工在 Excel 里写的值永远优先；attributes.derive=false 可整体关掉。
    // Excel 侧 attributes 既可能是 {名称:值} 也可能是 importer 给的 [{name,value}]，这里统一成对象。
    const rawAttrs = p.attributes as unknown;
    const manual: Record<string, string> = {};
    if (Array.isArray(rawAttrs)) {
      for (const item of rawAttrs as { name?: unknown; value?: unknown }[]) {
        const name = String(item?.name ?? '').trim();
        const value = String(item?.value ?? '').trim();
        if (name && value) manual[name] = value;
      }
    } else if (rawAttrs && typeof rawAttrs === 'object') {
      for (const [name, value] of Object.entries(rawAttrs as Record<string, unknown>)) {
        const text = String(value ?? '').trim();
        if (name.trim() && text) manual[name] = text;
      }
    }
    if (t.saveAttemptedAt) {
      await this.readback(t, shop, context);
      return;
    }

    const patch = (values: NonNullable<Task['apiDraft']>) =>
      context.patch({ apiDraft: { ...t.apiDraft, ...values } });

    const originalCategoryPath = String(p.category || '')
      .split(cfg.category.separator)
      .map((s) => s.trim())
      .filter(Boolean);
    const mapping = resolveCategoryMapping(p.category, cfg.category.mappings);
    if (mapping.ok === false && mapping.reason === 'many')
      throw new ExecutionError(
        'invalid_product',
        `类目映射配置重复：${mapping.candidates.join('、')}`,
        'edit_product',
      );
    const categoryPath = mapping.ok ? mapping.mapping.targetPath : originalCategoryPath;
    const plugin: DouyinCategoryPlugin = getDouyinCategoryPlugin(
      mapping.ok ? mapping.mapping.plugin : 'generic',
    );
    let categoryIds: string[] = [];
    const leaf = await context.step('resources', async () => {
      const resolved = await this.resolveCategory(shop, context, categoryPath);
      if (
        mapping.ok &&
        mapping.mapping.expectedLeafId &&
        resolved.leaf !== mapping.mapping.expectedLeafId
      )
        throw new ExecutionError(
          'invalid_product',
          `类目映射「${mapping.mapping.sourcePath}」解析出的叶子 ${resolved.leaf} 与配置 expectedLeafId=${mapping.mapping.expectedLeafId} 不一致`,
          'edit_product',
        );
      categoryIds = resolved.ids;
      const id = resolved.leaf;
      const numeric = Number(id);
      if (Number.isFinite(numeric)) patch({ categoryId: numeric });
      return id;
    });

    const schema = await context.step('form', () => this.schema(shop, context, leaf));
    // 配置 × 服务端约束对齐（配置与平台冲突时抛错，绝不动手建草稿）
    this.checkProfile(shop, schema);
    const capabilities: DouyinCapabilities = buildDouyinCapabilities({
      shopId: this.shopId(shop, schema),
      leafId: leaf,
      schema,
      profile: cfg,
    });
    context.patch(
      {},
      `类目能力：叶子 ${leaf}，插件 ${plugin.id}，属性 ${capabilities.attributes.length} 项，安装 ${capabilities.installation}`,
    );
    const derived = plugin.deriveAttributes({ product: p, profile: cfg });
    p.attributes = { ...derived, ...manual } as unknown as typeof p.attributes;
    let adaptedRecipe: CategoryRecipe | undefined;
    if (this.categoryAgent) {
      const schemaFields = schemaFieldsFromDouyin(schema);
      const adapted = await this.categoryAgent.resolveForCategory({
        platform: 'douyin',
        categoryKey: leaf,
        categoryPath: categoryPath.join(' > '),
        schemaFields,
        product: p,
        log: (message) => context.patch({}, message),
      });
      adaptedRecipe = adapted.recipe;
      if (Object.keys(adapted.attributes).length) {
        p.attributes = mergeAdaptedDouyinAttributes(
          derived,
          manual,
          adapted.attributes,
          schemaFields,
        ) as unknown as typeof p.attributes;
      }
      if (adapted.missingManualRequired.length) {
        context.patch(
          {},
          `类目必填合规项未自动编造，发布前请补充：${adapted.missingManualRequired.join('、')}`,
        );
      }
    }
    // 品牌业务 ID 是 schema 约束的一部分；在上传任何素材前先解析，
    // 避免空候选、歧义候选或未授权品牌留下无用的线上上传物。
    this.buildProperties(schema, (p.attributes || {}) as Record<string, string>, cfg, p.brand);

    const imageUrls: string[] = await context.step('images', () =>
      this.uploadImages(p, context, shop),
    );
    // 把本次上传结果按原图槽位落盘，读回时才能按 URL/顺序核对主图和详情。
    const imageRefs = [...(p.main || []), ...(p.detail || [])];
    if (imageRefs.length === imageUrls.length) {
      const uploads = { ...(t.apiDraft?.uploads || {}) };
      imageRefs.forEach((ref, index) => {
        if (ref && imageUrls[index]) uploads[ref] = { url: imageUrls[index], width: 0, height: 0 };
      });
      patch({ uploads });
    }

    let installation:
      { templateId?: string; skuProps?: Record<string, string>; template?: DyTemplate } | undefined;
    const storeInstallation = douyinInstallation(p);
    if (storeInstallation) {
      installation = await context.step('services', async () => {
        const list = await this.templates(shop, context, {
          leaf,
          categoryPath,
          categoryIds,
          skus: p.skus,
          properties: this.buildProperties(
            schema,
            (p.attributes || {}) as Record<string, string>,
            cfg,
            p.brand,
          ),
          shopId: this.shopId(shop, schema),
        });
        const wantId = storeInstallation.templateId?.trim() || '';
        const wantName =
          storeInstallation.templateName?.trim() ||
          (wantId ? '' : String(cfg.services.templateName || '').trim());
        let template: DyTemplate | undefined;
        if (wantName) {
          // Excel 里填的是后台页面上能看见的模板名（如「汽车堂到店安装」），按名字解析成模板 id
          template =
            list.find((x) => String(x.template_name).trim() === wantName) ||
            list.find((x) => String(x.template_name).includes(wantName)) ||
            list.find((x) => wantName.includes(String(x.template_name).trim()));
          if (!template) {
            // 每个店铺的到店安装模板是各自申请的（A 店「汽车堂」、B 店「车猪猪」），
            // 导出的 Excel 带的是来源店的名字，换店导入必然对不上。
            if (cfg.services.missingTemplate === 'first' && list[0]) {
              template = list[0];
              context.patch(
                {},
                `到店安装：本店没有「${wantName}」，已改用本店第一个模板「${template.template_name}」`,
              );
            } else
              throw new ExecutionError(
                'invalid_product',
                `当前店铺没有名为「${wantName}」的到店安装模板，可选：${list.map((x) => x.template_name).join('、') || '（空）'}。` +
                  '（换店铺搬商品时模板名会不同；可把 profile 的 services.missingTemplate 设为 first 自动改用本店第一个模板）',
                'edit_product',
              );
          }
        } else if (wantId) {
          template = list.find((x) => String(x.template_id) === wantId);
          if (!template) {
            // 模板 id 是店铺维度的：A 店导出的 id 在 B 店不存在，处理方式与名字对不上一致。
            if (cfg.services.missingTemplate === 'first' && list[0]) {
              template = list[0];
              context.patch(
                {},
                `到店安装：本店没有模板 id ${wantId}，已改用本店第一个模板「${template.template_name}」`,
              );
            } else
              throw new ExecutionError(
                'invalid_product',
                `当前店铺没有模板 id ${wantId}，可选：${list.map((x) => `${x.template_name}`).join('、') || '（空）'}`,
                'edit_product',
              );
          }
        } else if (cfg.services.defaultTemplate === 'first') {
          template = list[0];
        }
        const templateId = template ? String(template.template_id) : '';
        if (!templateId)
          throw new ExecutionError(
            'invalid_product',
            `没有指定到店安装模板，而且店铺可用模板列表为空（privilege=${cfg.services.privilegeCode}）`,
            'edit_product',
          );
        const skuProps: Record<string, string> = { ...cfg.services.skuProps };
        const legacy = p.services?.storeInstallation as
          { skuProps?: Record<string, string> } | undefined;
        const wanted = legacy?.skuProps || {};
        for (const d of template?.props || []) {
          const first = d.options[0];
          // 尺寸档位是按每条 SKU 的轮网自动算的，这里不做全局校验
          if (
            plugin.id === 'tire' &&
            cfg.services.sizeByRim &&
            String(d.key) === String(cfg.services.sizeProp)
          )
            continue;
          const given = wanted[d.key] ?? cfg.services.skuProps[d.key];
          if (given) {
            const hit = d.options.find(
              (o) => this.optName(o) === given || String(o.value_id) === given,
            );
            if (!hit)
              throw new ExecutionError(
                'invalid_product',
                `到店安装属性「${d.prop_name}」不接受「${given}」，可选：${d.options.map((o) => o.value_name).join('、')}`,
                'edit_product',
              );
            skuProps[d.key] = this.optName(hit);
            continue;
          }
          if (cfg.services.skuPropFallback === 'none')
            throw new ExecutionError(
              'invalid_product',
              `到店安装模板要求 SKU 属性「${d.prop_name}」，请在配置 services.skuProps 里指定`,
              'edit_product',
            );
          skuProps[d.key] = first ? String(first.value_name) : '';
        }
        return { templateId, skuProps, template };
      });
    }

    // 运费模板：资料里多半只写得出「名称」（后台 id 没人记），组包前先换成 id。
    const resolvedFreight = await this.resolveFreight(shop, context, this.freightInput(p));
    if (resolvedFreight !== undefined) {
      const saleBag = ((p as { sale?: Record<string, unknown> }).sale || {}) as Record<
        string,
        unknown
      >;
      saleBag.freight_id = resolvedFreight;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (p as any).sale = saleBag;
    }

    const body = await context.step('basic', async () =>
      this.buildBody({
        product: p,
        leaf,
        categoryPath,
        categoryIds,
        profile: cfg,
        categoryPlugin: plugin,
        schema,
        productId: t.apiDraft?.productId,
        imageUrls,
        storeInstallation: installation,
      }),
    );

    // 填了但当前类目没有的属性，必须让用户看见：以前只写控制台，页面上一片绿。
    if (this.lastSkippedAttributes.length)
      context.patch(
        {},
        `已跳过 ${this.lastSkippedAttributes.length} 个当前类目没有的属性：${this.lastSkippedAttributes
          .slice(0, 8)
          .join(
            '、',
          )}${this.lastSkippedAttributes.length > 8 ? ' …' : ''}（模板里那些行不属于这个类目，不是填错）`,
      );

    // site 模式：手工 POST 一定被 110102164 拦（「疑似非官方途径」），
    // 所以把值写进站点自己的表单节点，再让站点自己调 publishStore.saveGoods()，
    // 请求就是站点自己发的，风控不拦（实测见文档 51）。
    if (cfg.save.mode === 'site') {
      await this.siteSaveFlow(t, shop, context, cfg, schema, p, body, imageUrls);
      if (adaptedRecipe) this.categoryAgent?.markVerified('douyin', leaf, adaptedRecipe);
      return;
    }

    // 落盘意图 + 取页面侧请求元信息（__token 来自 store/cookie，_lid 每次现生成）
    const meta = await context.step('pre_save', async () => {
      await this.checkIdentity();
      const m = await this.meta(shop, context);
      context.patch({ saveAttemptedAt: new Date().toISOString() });
      return m;
    });
    // 保存必须带「页面本次发布会话」的 context.token；自己 getSchema 拿到的会被判非官方途径
    const sess = await this.session(shop, context);
    const bodyWithMeta: Record<string, unknown> = {
      ...(body as Record<string, unknown>),
      __token: meta.token,
      _bid: meta.bid,
      _lid: meta.lid,
    };
    if (sess.token) {
      const sc = (bodyWithMeta.schema as { context?: Record<string, unknown> } | undefined)
        ?.context;
      if (sc) {
        sc.token = sess.token;
        sc.n_token = sess.nToken;
        if (sess.feature)
          sc.feature = { ...(sc.feature as Record<string, unknown> | undefined), ...sess.feature };
      }
      const tc = bodyWithMeta.context as Record<string, unknown> | undefined;
      if (tc) {
        tc.token = sess.token;
        tc.n_token = sess.nToken;
        if (sess.feature)
          tc.feature = { ...(tc.feature as Record<string, unknown> | undefined), ...sess.feature };
      }
    }
    let route = this.saveUrl(shop, t.apiDraft?.productId);
    route += '&__token=' + encodeURIComponent(meta.token) + '&_bid=' + meta.bid;
    if (meta.lid) route += '&_lid=' + meta.lid;

    let saved: string;
    try {
      saved = await context.step('save', async () => {
        const { status, value } = await this.request<{
          errno?: number;
          code?: number;
          msg?: string;
          data?: { product_id?: string; error_detail?: unknown };
        }>(route, 'POST', bodyWithMeta, shop, context);
        const v = value as {
          code?: number;
          errno?: number;
          msg?: string;
          data?: { product_id?: string; error_detail?: unknown };
        };
        if (status === 404 || (v?.errno && v.errno !== 0) || (v?.code ?? 0) !== 0) {
          const detail = v?.data?.error_detail as
            { error_code?: number; global_error?: unknown; error_schema?: unknown } | undefined;
          throw new ExecutionError(
            detail?.error_code ? 'form_changed' : 'platform_changed',
            `保存草稿被拒：${v?.msg || '未知'}（errno=${v?.errno} code=${v?.code} error_code=${detail?.error_code ?? '-'}）`,
            'inspect_form',
            true,
            { errorDetail: detail },
          );
        }
        const id = v?.data?.product_id || t.apiDraft?.productId;
        if (!id)
          throw new ExecutionError('save_uncertain', '保存返回成功但没有商品编号', 'readback');
        patch({ productId: id });
        return id;
      });
    } catch (e) {
      const msg = String((e as Error)?.message || '');
      // 风控是概率性的：direct 撞上 110102164 就自动改走 site 通道，别让整单失败
      if (!cfg.save.fallbackSite || !/110102164|非官方途径/.test(msg)) throw e;
      context.patch({}, '直发撞到风控（110102164），自动改走 site 通道重存');
      await this.siteSaveFlow(t, shop, context, cfg, schema, p, body, imageUrls);
      if (adaptedRecipe) this.categoryAgent?.markVerified('douyin', leaf, adaptedRecipe);
      return;
    }

    // 用保存返回的编号读回：context.patch 不会改这个 t 对象，别拿 t.apiDraft 去读
    await this.readbackWithRetry(t, shop, context, saved, options);
    if (adaptedRecipe) this.categoryAgent?.markVerified('douyin', leaf, adaptedRecipe);
  }

  /**
   * 读回，带有限次重试：只有「已保存但暂时读不到」这类 save_uncertain 才重试
   * （列表/预览有延迟），字段不一致属于业务问题，重试不会变好，直接抛出。
   * 重试只发 GET，绝不再提交保存 —— 提交次数恒为 1。
   */
  private async readbackWithRetry(
    t: Task,
    shop: Shop,
    context: ExecutionContext,
    productId: string,
    options: DouyinSaveRecoveryOptions = {},
  ): Promise<void> {
    const retries = Math.max(0, Math.floor(Number(options.readbackRetries ?? 0)) || 0);
    const delay = Math.max(0, Math.floor(Number(options.readbackDelayMs ?? 800)) || 0);
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.readback(t, shop, context, productId);
        return;
      } catch (e) {
        context.guard();
        const uncertain = e instanceof ExecutionError && e.code === 'save_uncertain';
        if (!uncertain || attempt >= retries) throw e;
        if (delay) await new Promise((res) => setTimeout(res, delay));
      }
    }
  }

  /** 诊断用：上一次 site 保存实际写进站点的属性与 measure（真机跑一次就能对账） */
  private lastPropsSent: Record<string, unknown> = {};
  private lastMeasuresSent: Record<string, unknown> = {};

  /**
   * site 通道：把值写进站点自己的表单节点，再让站点调 publishStore.saveGoods()。
   * 请求是站点自己发的，风控不拦（详见文档 51）；direct 撞到 110102164 时回退到这条。
   */
  /**
   * 运费模板候选（后台真实选项：label=名称，value=模板 id）。
   * 站点自己的表单在初始化时会调这个 refetch，我们直接调同一个接口拿列表。
   */
  private async freightOptions(
    shop: Shop,
    context: ExecutionContext,
  ): Promise<Array<{ label: string; value: string }>> {
    const p = this.profile(shop);
    const route =
      '/product/tproduct/refetchSchema?action=freight_template_options_load' +
      `&appid=${p.save.appid}&_bid=${p.meta.bid}`;
    const res = await this.request<{
      data?: { model?: { freight_id?: { options?: Array<{ label?: string; value?: unknown }> } } };
    }>(route, 'POST', { action: 'freight_template_options_load' }, shop, context);
    const opts = res.value?.data?.model?.freight_id?.options || [];
    return opts
      .filter((o) => o && o.label !== undefined && o.value !== undefined)
      .map((o) => ({ label: String(o.label), value: String(o.value) }));
  }

  /** 资料里填的运费模板：可能是 id（纯数字，0=包邮），也可能是名称 */
  private freightInput(p: Product): string {
    const sale = ((p as { sale?: Record<string, unknown> }).sale || {}) as Record<string, unknown>;
    const fromSale = sale.freight_id;
    const fromFreight = (p as { freight?: unknown }).freight;
    const pick = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
    return pick(fromSale) || pick(fromFreight);
  }

  /**
   * 名称 → 模板 id。实测后台选项：7月运费模板=1087657858、运费模板的副本=835329090、包邮=0。
   * 找不到就抛错并列出可选项（绝不静默换成默认模板，运费算错是钱的事）。
   */
  private async resolveFreight(
    shop: Shop,
    context: ExecutionContext,
    raw: string,
  ): Promise<string | undefined> {
    const v = String(raw || '').trim();
    if (!v) return undefined;
    if (/^\d+$/.test(v)) return v;
    const opts = await this.freightOptions(shop, context);
    const same = (a: string, b: string) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
    const hit =
      opts.find((o) => same(o.label, v)) ||
      opts.find((o) => o.label.includes(v) || v.includes(o.label));
    if (!hit)
      throw new ExecutionError(
        'invalid_product',
        `运费模板「${v}」在后台不存在。可填名称：${opts.map((o) => o.label).join('、') || '（无）'}；` +
          '也可以直接填模板 id。',
        'edit_product',
      );
    if (!same(hit.label, v))
      console.log(`[douyin] 运费模板「${v}」按候选写成「${hit.label}」(${hit.value})`);
    return hit.value;
  }

  private async siteSaveFlow(
    t: Task,
    shop: Shop,
    context: ExecutionContext,
    cfg: DouyinProfile,
    schema: DySchema,
    p: Product,
    body: Record<string, unknown>,
    imageUrls: string[],
  ): Promise<void> {
    const model = ((body.schema as { model?: Record<string, { value?: unknown }> } | undefined)
      ?.model || {}) as Record<string, { value?: unknown }>;
    const attrs = (p.attributes || {}) as Record<string, string>;
    const bp = this.buildProperties(schema, attrs, cfg, p.brand);
    const props: Record<string, Array<{ value_id: string; value_name: string }>> = {};
    for (const [pid, v] of Object.entries(bp)) {
      props[pid] = v.values.map((x) => ({
        value_id: String(x.value_id),
        value_name: String(x.value_name),
      }));
    }
    const measures = this.buildMeasures(schema, attrs, cfg);
    this.lastPropsSent = props;
    this.lastMeasuresSent = measures;
    // 运费模板：Excel「抖店设置」里的 sale.freight_id 优先，其次 body 里的 freight_id
    // 运费模板：名称/id 都可以（大多数人只知道名称），execute 里已经解析过，这里再兜一层。
    const freightId = await this.resolveFreight(
      shop,
      context,
      this.freightInput(p) || String(model.freight_id?.value ?? ''),
    );
    // 首图必须是本地文件：类目推荐由「真实上传事件」触发，只写 pic 节点不算
    const firstRef = String((p.main || [])[0] || '');
    const seedImagePath = firstRef ? this.imageFilePath(p, firstRef) : '';
    if (!seedImagePath || !fs.existsSync(seedImagePath))
      throw new ExecutionError(
        'invalid_product',
        `site 模式需要一张本地首图：${seedImagePath || '(空)'}`,
        'resources',
      );
    // 商详图片：p.detail 里的本地文件（必须是文件，站点要真实上传事件）
    const detailFiles = (p.detail || [])
      .map((ref) => {
        const asset = p.images?.[String(ref)] as { url?: string } | undefined;
        const raw = String(ref);
        if (/^https?:/i.test(raw) || /^https?:/i.test(String(asset?.url || ''))) return '';
        const file = this.imageFilePath(p, raw);
        return fs.existsSync(file) ? file : '';
      })
      .filter(Boolean);
    // 3:4 主图 / 白底图：本地文件必须先换成站点 URL，否则写进去的是本地路径（判错第 2 条）
    const threeRefs = ((p as { threeToFour?: string[] }).threeToFour || [])
      .map(String)
      .filter(Boolean);
    const whiteRefs = ((p as { whiteBg?: string[] }).whiteBg || []).map(String).filter(Boolean);
    const threeUrls = threeRefs.length ? await this.uploadExtra(threeRefs, p, context, shop) : [];
    const whiteUrls = whiteRefs.length
      ? await this.uploadExtra(whiteRefs.slice(0, 1), p, context, shop)
      : [];
    // 「7天无理由退货」资料里填了才覆盖 after_sale，没填就交给站点默认
    const afterSale = this.afterSaleValue(p.services?.sevenDay, cfg);
    const siteSaved = await context.step('save', async () =>
      runSiteSave({
        bridge: this.bridge,
        profile: cfg,
        seedImagePath,
        model,
        imageUrls,
        // 主图只取「main」那一部分，剩下的算详情图（否则 pic 会把详情图也吸进去）
        mainCount: Math.min((p.main || []).length, cfg.images.maxMain),
        properties: props,
        measures,
        freightId,
        detailFiles,
        // 抖店专属可配字段（Excel 商品资料新增行）：全部在 SKU 之前注入
        shortTitle: (p as { shortTitle?: string }).shortTitle,
        threeToFour: threeUrls,
        whiteImage: whiteUrls[0],
        sale: (p as { sale?: Record<string, unknown> }).sale,
        fields: {
          ...((p as { fields?: Record<string, unknown> }).fields || {}),
          ...(afterSale ? { after_sale: afterSale } : {}),
          // 到店安装的商品级开关必须显式写进节点：站点的「商品权益」只把组件状态写回保存，
          // 不会从节点值回填（实测：只靠模板名解析出 id 时，这个开关会被站点重置成未选）。
          ...(model.privilege_service?.value
            ? { privilege_service: model.privilege_service.value }
            : {}),
        },
        // 只有真正走到“即将点保存”这一边界才落意图；导航/注入失败仍可安全重填。
        beforeSave: () => context.patch({ saveAttemptedAt: new Date().toISOString() }),
        // 每次真正 saveGoods 前都复核店铺，防止第一次失败后浏览器被切到另一家店。
        beforeEachSave: () => this.checkIdentity(),
        log: (msg) => {
          context.patch({}, msg);
          // 站内分阶段日志必须能落地，否则没法排查「保存为什么 27 秒」
          console.log('    ·', msg);
        },
      }),
    );
    // 拿到编号先落盘，再做读回：读回失败时仍能按原编号恢复。
    context.patch({
      goodsId: String(siteSaved.productId),
      apiDraft: { ...(t.apiDraft || {}), productId: String(siteSaved.productId) },
    });
    await this.readback(t, shop, context, siteSaved.productId);
  }

  /**
   * 前置检查：跑 execute 之前先问一遍「这单会不会白跑」，每项都返回证据而不是 boolean。
   * 依赖：页面已登录（要取 __token）+ 店铺配置可读。
   */
  async precheck(
    shop: Shop,
    context: ExecutionContext,
    p?: Product,
  ): Promise<
    Array<{ key: string; label: string; status: 'ok' | 'warn' | 'fail'; detail: string }>
  > {
    type Check = { key: string; label: string; status: 'ok' | 'warn' | 'fail'; detail: string };
    const out: Check[] = [];
    const add = (key: string, label: string, status: Check['status'], detail: string) =>
      out.push({ key, label, status, detail });
    const cfg = this.profile(shop);

    // 1) 店铺配置自身
    const prof = validateProfile(cfg);
    add(
      'profile',
      '店铺配置',
      prof.errors.length ? 'fail' : prof.warnings.length ? 'warn' : 'ok',
      prof.errors.length ? prof.errors.join('；') : prof.warnings.join('；') || '通过',
    );

    // 2) 页面身份（origin / 登录态由 dyPageMeta 校验，取不到 token 直接判失败）
    try {
      const m = await this.meta(shop, context);
      // 诊断只记录登录态，不泄露业务 token 或请求追踪号。
      add('identity', '页面身份 / 登录态', 'ok', '抖店页面已读取到登录凭据');
    } catch (e) {
      add('identity', '页面身份 / 登录态', 'fail', String((e as Error)?.message || e));
      return out;
    }

    // 3) 类目 + 4) 服务端 schema
    let schema: DySchema | undefined;
    let catPath: string[] = [];
    let catIds: string[] = [];
    let precheckPlugin: DouyinCategoryPlugin = getDouyinCategoryPlugin('generic');
    try {
      const originalPath = String(p?.category || '')
        .split(cfg.category.separator)
        .map((s) => s.trim())
        .filter(Boolean);
      const mapping = resolveCategoryMapping(p?.category, cfg.category.mappings);
      if (mapping.ok === false && mapping.reason === 'many')
        throw new ExecutionError(
          'invalid_product',
          `类目映射配置重复：${mapping.candidates.join('、')}`,
          'edit_product',
        );
      const pathArr = mapping.ok ? mapping.mapping.targetPath : originalPath;
      const plugin = getDouyinCategoryPlugin(mapping.ok ? mapping.mapping.plugin : 'generic');
      precheckPlugin = plugin;
      const res = await this.resolveCategory(shop, context, pathArr);
      if (
        mapping.ok &&
        mapping.mapping.expectedLeafId &&
        res.leaf !== mapping.mapping.expectedLeafId
      )
        throw new ExecutionError(
          'invalid_product',
          `映射叶子 ${res.leaf} 与 expectedLeafId=${mapping.mapping.expectedLeafId} 不一致`,
          'edit_product',
        );
      catPath = pathArr;
      catIds = res.ids;
      add('category', '类目', 'ok', `${res.leaf}（${res.ids.join(' > ')}，插件 ${plugin.id}）`);
      schema = await this.schema(shop, context, res.leaf);
      const model = (schema.model || {}) as Record<string, unknown>;
      const props = ((model.category_properties as { items?: unknown[] } | undefined)?.items || [])
        .length;
      add(
        'schema',
        '服务端 schema',
        'ok',
        `字段 ${Object.keys(model).length} 个 / 类目属性 ${props} 项`,
      );
      try {
        this.checkProfile(shop, schema);
      } catch (e) {
        add('schema_rules', 'schema 规则交叉核对', 'fail', String((e as Error)?.message || e));
      }
    } catch (e) {
      add('category', '类目', 'fail', String((e as Error)?.message || e));
    }

    if (!p) return out;

    // 5) 主图本地文件
    const main = p.main || [];
    const usable = main.filter((ref) => {
      const a = (p.images || {})[ref] as { path?: string } | undefined;
      const f = a?.path
        ? path.isAbsolute(a.path)
          ? a.path
          : path.resolve(this.directory, a.path)
        : '';
      return !!f && fs.existsSync(f);
    });
    add(
      'images',
      '主图本地文件',
      usable.length >= cfg.images.minMain ? 'ok' : 'fail',
      `${usable.length}/${main.length} 张可读（最少 ${cfg.images.minMain}，最多 ${cfg.images.maxMain}）`,
    );

    // 6) SKU 价格 / 库存 / 尺寸档
    const skus = p.skus || [];
    const priceBad = skus.filter((s) => !(Number(this.priceOf(s, cfg)) > 0));
    add(
      'skus',
      'SKU 价格',
      skus.length && !priceBad.length ? 'ok' : 'fail',
      `${skus.length} 条，价格异常 ${priceBad.length} 条`,
    );
    if (cfg.sku.zeroStockAllowed === false) {
      const zero = skus.filter((s) => Number(this.stockOf(s, cfg, String(p.title || ''))) <= 0);
      add(
        'stock',
        '库存',
        zero.length ? 'warn' : 'ok',
        `库存为 0 的 ${zero.length} 条（zeroStockAllowed=false）`,
      );
    }
    // 尺寸档仅属于轮胎到店安装：generic、未选择安装服务和未声明尺寸属性的模板均不检查。
    if (precheckPlugin.id === 'tire' && cfg.services.sizeByRim && douyinInstallation(p)) {
      const noRim = skus.filter(
        (s) =>
          !sizeBucketFromSpec(
            String((s.options && s.options[0] && s.options[0].value) || s.spec || ''),
          ),
      );
      add(
        'size',
        '轮胎尺寸分档',
        noRim.length ? 'fail' : 'ok',
        `${skus.length} 条，解析不出轮网的 ${noRim.length} 条`,
      );
    }

    // 7) 必填类目属性
    const items =
      (
        ((schema?.model || {}) as Record<string, unknown>).category_properties as
          { items?: Array<{ id: number | string; label: string; required?: boolean }> } | undefined
      )?.items || [];
    if (items.length) {
      // 预检与执行使用同一显式插件；人工属性覆盖插件推导值。
      const rawAttrs = p.attributes as unknown;
      const manual: Record<string, string> = {};
      if (Array.isArray(rawAttrs)) {
        for (const attr of rawAttrs as { name?: unknown; value?: unknown }[]) {
          const name = String(attr?.name ?? '').trim();
          const value = String(attr?.value ?? '').trim();
          if (name && value) manual[name] = value;
        }
      } else if (rawAttrs && typeof rawAttrs === 'object') {
        for (const [name, value] of Object.entries(rawAttrs as Record<string, unknown>)) {
          const text = String(value ?? '').trim();
          if (name.trim() && text) manual[name] = text;
        }
      }
      const attrs = { ...precheckPlugin.deriveAttributes({ product: p, profile: cfg }), ...manual };
      const missing = items.filter(
        (it) => it.required && !String(attrs[String(it.label)] ?? '').trim(),
      );
      // 存草稿不校验必填（实测能存成），缺的只挡「发布」；所以这里给 warn 而不是 fail
      add(
        'attributes',
        '必填类目属性',
        missing.length ? 'warn' : 'ok',
        missing.length
          ? `缺 ${missing.length} 项：${missing.map((m) => m.label).join('/')}（存草稿不受影响，发布前必须补）`
          : `${items.filter((i) => i.required).length} 项必填已填`,
      );
    }

    // 8) 到店安装模板（要模板列表能拉到，且 SKU 属性选项能对上）
    if (douyinInstallation(p)) {
      try {
        const tpls = await this.templates(shop, context, {
          leaf: catIds.length ? catIds[catIds.length - 1] : cfg.category.pinnedLeafId || '',
          categoryPath: catPath,
          categoryIds: catIds,
          skus,
          properties: schema
            ? this.buildProperties(
                schema,
                (p.attributes || {}) as Record<string, string>,
                cfg,
                p.brand,
              )
            : {},
          shopId: this.shopId(shop, schema),
        });
        add('services', '到店安装模板', tpls.length ? 'ok' : 'fail', `${tpls.length} 个模板`);
      } catch (e) {
        add(
          'services',
          '到店安装模板',
          'warn',
          `拉不到模板列表：${String((e as Error)?.message || e)}`,
        );
      }
    }
    return out;
  }

  /** 读回：预览 + 编辑态 schema 逐字段核对，草稿箱按编号确认落库。 */ async readback(
    t: Task,
    shop: Shop,
    context: ExecutionContext,
    productId?: string,
  ): Promise<void> {
    const cfg = this.profile(shop);
    const id = productId || t.apiDraft?.productId || t.goodsId;
    if (!id) throw new ExecutionError('save_uncertain', '没有商品编号，无法读回核对', 'readback');
    await context.step('saved_fields', async () => {
      const { value } = await this.request<{ code?: number; data?: Record<string, unknown> }>(
        this.url(shop, 'detail', id),
        'GET',
        undefined,
        shop,
        context,
      );
      const d = (value as { data?: Record<string, unknown> })?.data;
      if (!d || (value.code ?? 0) !== 0)
        throw new ExecutionError('save_uncertain', `previewDetail 读不到商品 ${id}`, 'readback');
      const snapshot = t.productSnapshot;
      const checks: NonNullable<Task['backendChecks']> = [];
      const record = (
        key: string,
        status: 'passed' | 'failed' | 'not_checked',
        message: string,
      ) => {
        checks.push({
          key,
          label: key,
          status,
          message,
          stage: 'saved',
          checkedAt: new Date().toISOString(),
        });
      };
      const unwrap = (v: unknown): unknown =>
        v && typeof v === 'object' && 'value' in v ? (v as DyField).value : v;
      const norm = (v: unknown) =>
        String(v ?? '')
          .normalize('NFKC')
          .replace(/\s+/g, '');
      const title = (v: unknown, prefix: unknown, suffix: unknown) => {
        let s = norm(v);
        const pre = norm(prefix),
          post = norm(suffix);
        if (pre && s.startsWith(pre)) s = s.slice(pre.length);
        if (post && s.endsWith(post)) s = s.slice(0, -post.length);
        return s;
      };
      const name = String(d.name || unwrap(d.title) || '');
      const wantTitle = (cfg.title.prefix + String(snapshot?.title || '').trim() + cfg.title.suffix)
        .trim()
        .slice(0, cfg.title.max);
      record(
        'title',
        !norm(name) || !norm(snapshot?.title)
          ? 'failed'
          : title(
                name,
                unwrap(d.title_prefix) ?? cfg.title.prefix,
                unwrap(d.title_suffix) ?? cfg.title.suffix,
              ) === title(wantTitle, cfg.title.prefix, cfg.title.suffix)
            ? 'passed'
            : 'failed',
        !norm(name) ? '读回没有标题' : '归一化后核对完整标题（不使用前 N 字匹配）',
      );
      const status = d.status == null ? NaN : Number(d.status);
      record(
        'draft_status',
        !Number.isFinite(status)
          ? 'not_checked'
          : !cfg.readback.draftStatus.length || cfg.readback.draftStatus.includes(status)
            ? 'passed'
            : 'failed',
        `读回状态 ${d.status ?? 'unknown'}${Number.isFinite(status) && cfg.readback.draftStatus.length && !cfg.readback.draftStatus.includes(status) ? ' 不是草稿状态' : ''}`,
      );

      // 只查询带 product_id 的编辑态；不能把新建 schema 的默认值当成已保存值。
      const sources: { source: string; data: Record<string, unknown> }[] = [
        { source: 'previewDetail', data: d },
      ];
      let schemaNote = '';
      const leaf = t.apiDraft?.categoryId || cfg.category.pinnedLeafId;
      if (leaf) {
        try {
          const route =
            this.url(shop, 'schema', String(leaf)) +
            '&product_id=' +
            encodeURIComponent(String(id));
          const { value: edited } = await this.request<{ code?: number; data?: DySchema }>(
            route,
            'GET',
            undefined,
            shop,
            context,
          );
          if ((edited.code ?? 0) === 0 && edited.data?.model) {
            const returnedId = edited.data.context?.product_id;
            if (returnedId != null && String(returnedId) !== String(id))
              schemaNote = '编辑态 schema 返回其他商品编号';
            else sources.push({ source: 'getSchema', data: edited.data.model });
          } else schemaNote = '编辑态 getSchema 未返回 model';
        } catch (e) {
          context.guard();
          if (e instanceof ExecutionError && e.code === 'shop_changed') throw e;
          schemaNote = '编辑态 getSchema 不可用';
        }
      } else schemaNote = '没有目标叶子 ID，未请求编辑态 getSchema';
      const values = (keys: string[]) =>
        sources.flatMap(({ source, data }) =>
          keys
            .filter(
              (key) => Object.prototype.hasOwnProperty.call(data, key) && unwrap(data[key]) != null,
            )
            .map((key) => ({ source, value: unwrap(data[key]) })),
        );
      const canonical = (v: unknown): string => {
        const normalize = (x: unknown): unknown => {
          if (Array.isArray(x)) return x.map(normalize);
          if (x && typeof x === 'object')
            return Object.fromEntries(
              Object.entries(x)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, val]) => [k, normalize(val)]),
            );
          return typeof x === 'number' ? String(x) : x;
        };
        return JSON.stringify(normalize(v));
      };
      const check = (
        key: string,
        aliases: string[],
        expected: unknown,
        compare = (a: unknown, b: unknown): boolean | null => canonical(a) === canonical(b),
      ) => {
        const got = values(aliases);
        const results = expected === undefined ? [] : got.map((v) => compare(v.value, expected));
        // 页面/接口没返回该字段时（富文本描述常见），只能判“无法确认”，不能判“不一致”。
        const emptyGot =
          got.length > 0 &&
          got.every((v) => v.value === '' || v.value === null || v.value === undefined);
        const failed = results.includes(false) && !emptyGot;
        const complete = results.length > 0 && results.every((r) => r === true);
        // 图片类失败要带张数，否则只知道「不一致」不知道差在哪。
        const imageEvidence =
          key === 'pic' || key === 'description'
            ? `（读回 ${imageUrls(got[0]?.value)?.filter(Boolean).length ?? '?'} 张，提交 ${Array.isArray(expected) ? expected.length : '?'} 张）`
            : '';
        record(
          key,
          failed ? 'failed' : complete ? 'passed' : 'not_checked',
          failed
            ? `${key === 'sku_detail' ? 'SKU 行数/价格/库存/规格' : key === 'pic' ? '主图数量/URL/顺序' : key} 读回与提交基准不一致${imageEvidence}${
                key === 'sku_detail' ? `（${skuDiff || '差异未知'}${backfillNote}）` : ''
              }`
            : complete
              ? `严格核对：${got.map((v) => v.source).join('/')}${key === 'sku_detail' ? backfillNote : ''}`
              : `unknown：${expected === undefined ? '缺少可恢复的提交基准' : !got.length ? '接口未返回字段' : '字段只返回部分信息'}；${schemaNote}`,
        );
      };
      check(
        'category_leaf_id',
        ['category_leaf_id', 'goods_category'],
        leaf ? String(leaf) : undefined,
        (actual, expected) => {
          const v =
            actual && typeof actual === 'object'
              ? (actual as Record<string, unknown>).category_leaf_id
              : actual;
          return v == null ? null : String(v) === String(expected);
        },
      );
      const specNames = new Map<string, string>();
      for (const { value } of values(['spec_detail'])) {
        if (!Array.isArray(value)) continue;
        for (const dim of value)
          for (const v of dim.spec_values || []) specNames.set(String(v.id), norm(v.name));
      }
      const money = (v: unknown) => {
        if (v == null || String(v).trim() === '') return NaN;
        const n = Number(String(v).replace(/[,¥￥\s]/g, ''));
        return Number.isFinite(n) ? Math.round(n * 100) : NaN;
      };
      // 刚保存时后台可能还没回填 SKU 行：先等一次再判定，避免把「未回填」误判成「不一致」。
      const skuRowsIn = (data: Record<string, unknown>): unknown[] => {
        const raw = unwrap(data.sku_detail ?? data.skus);
        return Array.isArray(raw) ? raw : [];
      };
      const backfillWaits = (
        Array.isArray(cfg.readback.skuBackfillWaits) ? cfg.readback.skuBackfillWaits : []
      )
        .map((ms) => Number(ms))
        .filter((ms) => Number.isFinite(ms) && ms >= 0)
        .slice(0, 5);
      let backfillNote = '';
      if (
        backfillWaits.length &&
        (snapshot?.skus || []).length &&
        sources.every(({ data }) => !skuRowsIn(data).length)
      ) {
        let waited = 0;
        for (const wait of backfillWaits) {
          await new Promise((resolve) => setTimeout(resolve, wait));
          waited += wait;
          context.guard();
          try {
            const { value: again } = await this.request<{
              code?: number;
              data?: Record<string, unknown>;
            }>(this.url(shop, 'detail', id), 'GET', undefined, shop, context);
            const fresh = (again as { data?: Record<string, unknown> })?.data;
            const preview = sources.find((s) => s.source === 'previewDetail');
            if (fresh && preview) preview.data = fresh;
            if (fresh && skuRowsIn(fresh).length) {
              backfillNote = `（等待 ${(waited / 1000).toFixed(1)} 秒后 SKU 行才回填）`;
              break;
            }
          } catch (e) {
            if (e instanceof ExecutionError && e.code === 'shop_changed') throw e;
            break;
          }
        }
        if (!backfillNote && sources.every(({ data }) => !skuRowsIn(data).length))
          backfillNote = `（等待 ${(waited / 1000).toFixed(1)} 秒后 SKU 行仍未回填，按未回填处理）`;
      }
      let skuDiff = '';
      // market_price 不是逐行成交价，不能用它为 SKU 价格背书。
      check('sku_detail', ['sku_detail', 'skus'], snapshot?.skus, (actual, expected) => {
        if (!Array.isArray(actual)) {
          skuDiff = '读回没有 sku_detail 数组';
          return false;
        }
        const skus = expected as Product['skus'];
        if (actual.length !== skus.length) {
          const shown = actual
            .slice(0, 6)
            .map((row, i) => {
              const r = (row || {}) as Record<string, unknown>;
              return `${i + 1}:${norm(r.spec_model_code ?? r.spec ?? '?') || '?'}`;
            })
            .join(', ');
          skuDiff = `行数 实际 ${actual.length} ≠ 期望 ${skus.length}${shown ? `，读回规格 ${shown}` : ''}`;
          return false;
        }
        const remaining = new Set(actual.map((_, i) => i));
        let complete = true;
        for (const sku of skus) {
          const names = (sku.options || []).map((o) => norm(o.value));
          const combo = (names.length ? names : [norm(sku.spec || cfg.sku.fallbackSpecName)])
            .sort()
            .join('|');
          const code = names[0] || norm(sku.spec || cfg.sku.fallbackSpecName);
          // 商家编码（Excel「规格编码」）才是要和 spec_model_code 比的东西；没填就不比。
          const wantCode = norm(sku.code);
          const keyOf = (row: Record<string, unknown> | null | undefined) => {
            const ids = row?.spec_detail_ids;
            return Array.isArray(ids) && ids.length && ids.every((x) => specNames.has(String(x)))
              ? ids
                  .map((x) => specNames.get(String(x)))
                  .sort()
                  .join('|')
              : '';
          };
          let index = [...remaining].find(
            (i) =>
              keyOf(actual[i]) === combo ||
              (wantCode && norm(actual[i]?.spec_model_code) === wantCode) ||
              // 平台有时把规格值名写进 spec_model_code
              norm(actual[i]?.spec_model_code ?? actual[i]?.spec) === code,
          );
          if (index === undefined) {
            if (
              [...remaining].some(
                (i) => keyOf(actual[i]) || norm(actual[i]?.spec_model_code ?? actual[i]?.spec),
              )
            ) {
              skuDiff = `规格对不上：期望 ${combo || code}，读回里没有对应的行`;
              return false;
            }
            index = [...remaining][0];
            complete = false;
          }
          remaining.delete(index);
          const row = actual[index];
          if (!row || typeof row !== 'object') {
            skuDiff = `第 ${index + 1} 行不是有效对象`;
            return false;
          }
          const rowCode = norm(row.spec_model_code);
          if (wantCode && row.spec_model_code != null && rowCode !== wantCode) {
            skuDiff = `规格编码（商家编码）不一致：期望 ${wantCode}，实际 ${rowCode || '(空)'}`;
            return false;
          }
          if (!wantCode && rowCode && rowCode !== combo) {
            // 没填商家编码时平台会自己塞内部编号（例如 2926973），那不是我们的编码，忽略即可。
          }
          if (keyOf(row) && keyOf(row) !== combo) {
            skuDiff = `规格组合不一致：期望 ${combo}，实际 ${keyOf(row)}`;
            return false;
          }
          if (Array.isArray(row.spec_detail_ids) && row.spec_detail_ids.length && !keyOf(row))
            complete = false;
          const price = row.price ?? row.sale_price;
          const cents = row.price_cent ?? row.price_cents;
          const wantCents = money(this.priceOf(sku, cfg));
          if (price == null && cents == null) complete = false;
          else if ((cents != null ? Number(cents) : money(price)) !== wantCents) {
            const gotCents = cents != null ? Number(cents) : money(price);
            skuDiff = `第 ${index + 1} 行价格不一致：期望 ¥${(wantCents / 100).toFixed(2)}，实际 ¥${
              Number.isFinite(gotCents) ? (gotCents / 100).toFixed(2) : String(price ?? cents)
            }`;
            return false;
          }
          const stock =
            row.stock_info?.stock_num ?? row.self_sell_stock ?? row.stock_num ?? row.stock;
          const wantStock = this.stockOf(sku, cfg, snapshot?.title || '');
          if (stock == null) complete = false;
          else if (Number(stock) !== wantStock) {
            skuDiff = `第 ${index + 1} 行库存不一致：期望 ${wantStock}，实际 ${String(stock)}`;
            return false;
          }
        }
        return complete ? true : null;
      });
      const imageUrls = (v: unknown): string[] | null => {
        if (v === '') return [];
        if (typeof v === 'string' && /<img\b/i.test(v))
          return [...v.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) =>
            m[1].replace(/&amp;/g, '&'),
          );
        if (!Array.isArray(v)) return null;
        return v.map((x) => (typeof x === 'string' ? x : String(x?.url || '')));
      };
      const expectedImages = (refs: string[]) =>
        refs.map((ref) => {
          const uploaded = t.apiDraft?.uploads?.[ref]?.url;
          const url = uploaded || (/^https?:\/\//i.test(ref) ? ref : snapshot?.images?.[ref]?.url);
          return url && /^https?:\/\//i.test(url) ? url : '';
        });
      // 站点会把图片地址换成带签名/参数的 CDN 形式，比原串会把「同一张图」判成不一致。
      const stripQuery = (u: string) => u.trim().split('#')[0].split('?')[0];
      const compareImages =
        (mode: 'strict' | 'contains') =>
        (a: unknown, b: unknown): boolean | null => {
          const raw = imageUrls(a),
            expected = (b as string[]).map(stripQuery);
          // 认不出的返回结构只能判「无法确认」，不能判「不一致」。
          if (!raw) return null;
          const got = raw.map(stripQuery);
          if (mode === 'strict') {
            if (got.length !== expected.length) return false;
            if (got.some((url, i) => expected[i] && url && url !== expected[i])) return false;
            return got.every(Boolean) && expected.every(Boolean) ? true : null;
          }
          // 详情图：站点会自己补占位图/美化长图，只要求提交的图按顺序出现在读回里。
          let at = 0;
          for (const url of got) if (at < expected.length && url && url === expected[at]) at += 1;
          return at === expected.length ? (got.every(Boolean) ? true : null) : false;
        };
      check(
        'pic',
        ['pic', 'main_image'],
        expectedImages((snapshot?.main || []).slice(0, cfg.images.maxMain)),
        compareImages('strict'),
      );
      // 没有详情图时，站点会自己生成占位详情/美化长图；不能拿空数组硬比对。
      if ((snapshot?.detail || []).length)
        check(
          'description',
          ['description', 'detail', 'detail_images'],
          expectedImages(snapshot?.detail || []),
          compareImages('contains'),
        );
      const fields =
        (snapshot as Product & {
          fields?: Record<string, unknown>;
          sale?: Record<string, unknown>;
        }) || {};
      const submitted = { ...(fields.fields || {}), ...(fields.sale || {}) };
      check('freight_id', ['freight_id'], submitted.freight_id ?? t.apiDraft?.freightId);
      const installation = douyinInstallation(snapshot);
      const templateId = t.apiDraft?.installTemplateId || installation?.templateId;
      // 没有开到店安装时，站点可能返回空对象/默认值；不把“没开”当成不一致。
      if (
        installation ||
        templateId ||
        submitted.privilege_service ||
        submitted.goods_srv_templates
      ) {
        check(
          'privilege_service',
          ['privilege_service'],
          submitted.privilege_service ??
            (!installation
              ? { [`privilege#${cfg.services.privilegeCode}`]: { selected: false, option_id: '' } }
              : templateId
                ? {
                    [`privilege#${cfg.services.privilegeCode}`]: {
                      selected: true,
                      option_id: String(templateId),
                    },
                  }
                : undefined),
        );
        check('goods_srv_templates', ['goods_srv_templates'], submitted.goods_srv_templates);
      }
      for (const [key, expected] of Object.entries(submitted)) {
        if (
          ['freight_id', 'privilege_service', 'goods_srv_templates'].includes(key) ||
          expected == null
        )
          continue;
        check(key, [key], expected);
      }
      // 未知配置键也要产生缺证据，不能因拼写错误绕过必核规则。
      for (const key of cfg.readback.requireDeepFields || []) {
        const aliases: Record<string, string> = {
          skus: 'sku_detail',
          main_image: 'pic',
          detail: 'description',
          goods_category: 'category_leaf_id',
        };
        const canonicalKey = aliases[key] || key;
        if (!checks.some((c) => c.key === canonicalKey))
          record(canonicalKey, 'not_checked', 'unknown：没有该字段的提交基准或核对器');
      }
      context.patch({
        backendChecks: [...(t.backendChecks || []).filter((c) => c.stage !== 'saved'), ...checks],
      });
      const requiredAliases: Record<string, string> = {
        skus: 'sku_detail',
        main_image: 'pic',
        detail: 'description',
        goods_category: 'category_leaf_id',
      };
      const required = (cfg.readback.requireDeepFields || []).map(
        (key) => requiredAliases[key] || key,
      );
      // 诊断（只记录，不判失败）：品牌到底挂在哪、类目属性都叫什么名字。
      // 真机跑一次就能从「核对已保存资料」里直接读到，不用再猜节点名。
      const dumpModel =
        (sources.find((s) => s.source === 'getSchema') || sources[0])?.data ||
        ({} as Record<string, unknown>);
      const brandKeys = Object.keys(dumpModel).filter((k) =>
        /brand|spu|标品|origin|model/i.test(k),
      );
      const cpAll = ((dumpModel.category_properties as { items?: DyField[] } | undefined)?.items ||
        []) as DyField[];
      const valOf = (it: DyField) => {
        const v = (it as { value?: unknown }).value;
        if (!Array.isArray(v)) return '';
        return v
          .map((x) => String((x as { value_name?: unknown }).value_name ?? ''))
          .filter(Boolean)
          .join('|');
      };
      const cpBrief = cpAll.slice(0, 24).map((it) => {
        const o = (((it as { options?: unknown[] }).options || [])[0] || undefined) as
          Record<string, unknown> | undefined;
        const oKeys = o ? Object.keys(o).join(',') : '无选项';
        return `${String(it.property_name || it.label || '')}#${String(it.property_id || '')}=${valOf(it) || '空'}(${oKeys})`;
      });
      const optSample = (() => {
        const brand = cpAll.find((it) => /品牌/.test(String(it.property_name || it.label || '')));
        const o = brand && ((brand as { options?: unknown[] }).options || [])[0];
        return o ? JSON.stringify(o).slice(0, 160) : '-';
      })();
      record(
        'props_sent',
        'not_checked',
        `提交属性=${Object.keys(this.lastPropsSent).join(',') || '-'}；measure=${
          Object.keys(this.lastMeasuresSent || {}).join(',') || '-'
        }；明细=${JSON.stringify(this.lastPropsSent).slice(0, 320)}`,
      );
      record(
        'schema_dump',
        'not_checked',
        `品牌相关节点=${brandKeys.join(',') || '-'}；类目属性=${cpBrief.join(' / ') || '-'}；品牌首个选项=${optSample}；schema 说明=${schemaNote || '-'}`,
      );
      const mismatch = checks.filter((c) => c.status === 'failed');
      const missing = checks.filter((c) => required.includes(c.key || '') && c.status !== 'passed');
      if (mismatch.length || missing.length)
        throw new ExecutionError(
          mismatch.length ? 'saved_mismatch' : 'save_uncertain',
          [
            ...mismatch.map((c) => c.message),
            ...missing
              .filter((c) => c.status !== 'failed')
              .map((c) => `${c.key} 必核字段缺少完整证据（unknown）`),
          ].join('；'),
          'readback',
        );
      // 草稿箱必须能按商品编号找到唯一草稿；列表有缓存，允许短轮询并翻页。
      let foundDraft = false;
      for (let attempt = 0; attempt < 3 && !foundDraft; attempt += 1) {
        if (attempt) await new Promise((res) => setTimeout(res, 2000));
        for (let page = 0; page < 5 && !foundDraft; page += 1) {
          const list = await this.listDrafts(shop, context, { page, size: 100 });
          const row = list.rows.find((item) => item.productId === String(id));
          if (row) {
            if (!row.isDraft)
              throw new ExecutionError(
                'saved_mismatch',
                `草稿箱里商品 ${id} 的状态不是草稿（status=${row.status}），不能判定保存成功`,
                'readback',
              );
            foundDraft = true;
            break;
          }
          const total = Number(list.total || 0);
          // 列表 data 是键为 "0"/"1" 的对象，单页可能不足 100 条但仍有下一页：用 total 判终止，拿不到 total 时以空页为终止。
          if (!list.rows.length || (total > 0 && (page + 1) * 100 >= total)) break;
        }
      }
      if (!foundDraft)
        throw new ExecutionError(
          'save_uncertain',
          `草稿箱前五页没有找到商品 ${id}，可能是列表延迟或保存未落库；请到后台按编号核对，不能当作已成功`,
          'readback',
        );
      context.patch({
        goodsId: String(id),
        apiDraft: { ...(t.apiDraft || {}), productId: String(id) },
      });
      return d;
    });
  }

  /** 草稿箱列表：删除前必须用它核对「确实还是草稿」 */
  async listDrafts(
    shop: Shop,
    context: ExecutionContext,
    opts: { page?: number; size?: number } = {},
  ): Promise<{
    total: number;
    rows: { productId: string; name: string; status: number; isDraft: boolean }[];
  }> {
    const p = this.profile(shop);
    const route =
      p.endpoints.draftList
        .replace('{page}', String(opts.page ?? 0))
        .replace('{size}', String(opts.size ?? 50)) +
      // 列表接口有缓存，加一个时间戳避免读到旧结果
      (p.endpoints.draftList.includes('?') ? '&' : '?') +
      '_t=' +
      Date.now();
    const { value } = await this.request<{
      code?: number;
      total?: number;
      data?: Record<string, unknown>;
    }>(route, 'GET', undefined, shop, context);
    const rows: { productId: string; name: string; status: number; isDraft: boolean }[] = [];
    const data = (value as { data?: Record<string, unknown> })?.data;
    if (data && typeof data === 'object') {
      // 站点这个接口的 data 不是数组，而是以 "0"/"1"/"2" 为键的对象
      for (const key of Object.keys(data)) {
        const row = data[key] as Record<string, unknown> | undefined;
        if (!row || typeof row !== 'object') continue;
        const pid = String(row.product_id ?? '');
        if (!pid) continue;
        const status = Number(row.status ?? -1);
        const draftStatus = Number(row.draft_status ?? 1);
        rows.push({
          productId: pid,
          name: String(row.name ?? ''),
          status,
          isDraft: status === 0 && draftStatus === 1,
        });
      }
    }
    return { total: Number((value as { total?: number })?.total ?? rows.length), rows };
  }

  /**
   * 删草稿。安全底线（不许放宽）：
   *  - 只接受显式传入的商品编号，绝不「删全部」
   *  - 每个编号必须先在草稿箱列表里查到，且 status=0（草稿）
   *  - dryRun 时只报告不动作；执行后必须复查列表确认已消失
   */
  async deleteDrafts(
    shop: Shop,
    context: ExecutionContext,
    productIds: string[],
    opts: { dryRun?: boolean } = {},
  ): Promise<{
    before: number;
    after: number;
    decided: { productId: string; action: 'delete' | 'would-delete' | 'skip'; reason: string }[];
    gone: string[];
    remain: string[];
  }> {
    const pids = [
      ...new Set(productIds.map((x) => String(x).trim()).filter((x) => /^\d{15,20}$/.test(x))),
    ];
    if (pids.length !== new Set(productIds.map((x) => String(x).trim())).size)
      throw new ExecutionError(
        'invalid_product',
        '有商品编号格式不对（只允许 15~20 位数字），已中止',
        'retry',
      );
    if (!pids.length)
      throw new ExecutionError('invalid_product', '没有合法的商品编号，拒绝执行删除', 'retry');

    const before = await this.listDrafts(shop, context, { size: 100 });
    const known = new Map(before.rows.map((r) => [r.productId, r]));
    const decided = pids.map((pid) => {
      const row = known.get(pid);
      if (!row) return { productId: pid, action: 'skip' as const, reason: '不在草稿箱列表里' };
      if (!row.isDraft)
        return {
          productId: pid,
          action: 'skip' as const,
          reason: `状态不是草稿（status=${row.status}）`,
        };
      return {
        productId: pid,
        action: opts.dryRun ? ('would-delete' as const) : ('delete' as const),
        reason: row.name.slice(0, 40) || '草稿',
      };
    });
    const targets = decided.filter((d) => d.action === 'delete').map((d) => d.productId);
    if (!targets.length)
      return { before: before.total, after: before.total, decided, gone: [], remain: targets };

    const p = this.profile(shop);
    const route =
      p.endpoints.deleteDraft +
      (p.endpoints.deleteDraft.includes('?') ? '&' : '?') +
      `appid=${p.save.appid}`;
    const form = new URLSearchParams();
    for (const pid of targets) form.append('product_ids[]', pid);
    form.append('appid', String(p.save.appid));
    const { value } = await this.request<{ code?: number; msg?: string }>(
      route,
      'POST',
      undefined,
      shop,
      context,
      {
        formBody: form.toString(),
      },
    );
    if (Number((value as { code?: number })?.code ?? -1) !== 0)
      throw new ExecutionError(
        'platform_changed',
        `删除草稿被拒：${(value as { msg?: string })?.msg || '(无 msg)'}（code=${(value as { code?: number })?.code}）`,
        'retry',
      );

    // 删除是异步生效的：站点列表有缓存/延迟，轮询确认它真的消失
    let after = await this.listDrafts(shop, context, { size: 100 });
    let remain = targets;
    for (let i = 0; i < 8 && remain.length; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 900));
      after = await this.listDrafts(shop, context, { size: 100 });
      const leftSet = new Set(after.rows.map((r) => r.productId));
      remain = targets.filter((pid) => leftSet.has(pid));
    }
    const left = new Set(after.rows.map((r) => r.productId));
    const gone = targets.filter((pid) => !left.has(pid));
    if (remain.length)
      throw new ExecutionError(
        'save_uncertain',
        `删除接口返回成功但列表里还在：${remain.join(',')}`,
        'readback',
      );
    return { before: before.total, after: after.total, decided, gone, remain };
  }
}

export { DOUYIN_PROFILE_DEFAULTS };
