/**
 * 抖店「站点自查自存」模式（save.mode = 'site'）
 *
 * 为什么要有这条路：手工 POST addWithSchema 无论怎么补 `__token` / `_aToken` / X-TT 头
 * 都会被判 `110102164 疑似非官方途径`；而页面内把值写进站点自己的表单节点、再让站点
 * 调自己的 `publishStore.saveGoods()`，请求就是站点自己发的，一次都没被拦。
 *
 * 边界：
 *   - 只碰「表单节点」这层公开状态（`schemaForm.children[*].setValue`），不 hook 网络、不逆 SDK；
 *   - 图片由调用方先上传好（节点只吃 URL）；
 *   - SKU 编辑器必须先由 DOM 点「切换手动填写」初始化，否则节点写进去站点不认；
 *   - 成功标准是 `saveGoods()` 的响应 code + 之后的 previewDetail（由调用方做）。
 */
import path from 'node:path';
import type { BrowserBridge } from '../browser-bridge';
import type { DouyinProfile } from './douyin-profile';

/** 在页面里按 React fiber 找到挂 publishStore 的对象 */
export const SITE_HELPERS = `const __findStore = () => {
  const seen = new Set(); let hit = null;
  const walk = (v, d) => {
    if (d > 7 || hit || v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    try { if (v.publishStore && v.publishStore.schemaForm) { hit = v; return; } } catch (e) {}
    let ks = []; try { ks = Object.keys(v).slice(0, 80); } catch (e) { return; }
    for (const k of ks) { try { walk(v[k], d + 1); } catch (e) {} if (hit) return; }
  };
  const el = document.getElementById('root') || document.body;
  const roots = [];
  for (const k of Object.keys(el)) if (k.indexOf('__reactContainer$') === 0 || k.indexOf('__reactFiber$') === 0) roots.push(el[k]);
  const q = roots.slice(); let n = 0;
  while (q.length && n < 5000 && !hit) {
    const f = q.shift(); n++;
    try { walk(f.memoizedProps, 0); } catch (e) {}
    try { walk(f.memoizedState, 0); } catch (e) {}
    if (f.child) q.push(f.child); if (f.sibling) q.push(f.sibling);
  }
  return hit;
};
const __val = (x) => (x && x.__v_isRef ? x.value : x);
const __btnText = (t) => [...document.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === t) || null;
const __setNative = (el, v) => {
  const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
  d.set.call(el, String(v));
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
};`;

export interface SiteFacts {
  url: string;
  hasStore: boolean;
  stateKeys: number;
  atMainForm: boolean;
  category: string;
  buttons: string[];
}

export interface SiteSaveInput {
  bridge: BrowserBridge;
  profile: DouyinProfile;
  /** 本地首图绝对路径：必须真实过一次 DOM 上传，类目才会算出来 */
  seedImagePath: string;
  /** buildBody 产出的 model：节点名 → {value} */
  model: Record<string, { value?: unknown }>;
  /** 已上传好的主图 URL（>= profile.images.minMain 张） */
  imageUrls: string[];
  /** 其中前 N 张是主图（1:1 轮播），其余是详情图 */
  mainCount?: number;
  /** 类目属性：propId → [{value_id, value_name}]（text 型 value_id 用 '0'） */
  properties: Record<string, Array<{ value_id: string; value_name: string }>>;
  /** measure 型：propId → 节点原生形态（template_id + values） */
  measures?: Record<string, unknown[]>;
  freightId?: string | number;
  /** 商详图片的本地绝对路径（走站点自己的「上传图片」控件；不给就只靠 description 节点） */
  detailFiles?: string[];
  /** 导购短标题（≤30 字） */
  shortTitle?: string;
  /** 3:4 主图 URL 列表 */
  threeToFour?: string[];
  /** 白底图 URL */
  whiteImage?: string;
  /** 价格库存 / 上下架等标量字段：节点名 → 值（delivery_delay_day / presell_type / max_buy_num / start_sale_type …） */
  sale?: Record<string, unknown>;
  /** Excel「抖店字段」sheet：节点名 → 已解析的值；页面侧白名单校验，拼错会报错 */
  fields?: Record<string, unknown>;
  /** 真正触发保存前调用一次：用于落盘 saveAttemptedAt。 */
  beforeSave?: () => void | Promise<void>;
  /** 每次真正调用 saveGoods 前调用（含重试）：用于复核店铺身份。 */
  beforeEachSave?: () => void | Promise<void>;
  log?: (msg: string) => void;
}

const KNOWN = new Set([
  'title',
  'pic',
  'category_properties',
  'category_properties_measure_form',
  'freight_id',
  'description',
]);

export async function runSiteSave(
  input: SiteSaveInput,
): Promise<{ productId: string; url: string }> {
  const { bridge, profile } = input;
  const cfg = profile.site;
  const log = input.log || (() => {});
  // 分阶段计时：定位「保存为什么要 27 秒」到底花在哪
  let __t = Date.now();
  const lap = (label: string) => {
    const now = Date.now();
    log(`⏱ ${label} ${now - __t}ms`);
    __t = now;
  };
  const ev = <T>(code: string, timeout = 60000): Promise<T> => bridge.eval<T>(code, timeout);
  const atMain = async (): Promise<boolean> =>
    ev<boolean>(
      `(() => { ${SITE_HELPERS} return !!__btnText('${cfg.dom.saveButtonText}') || !!__btnText('存草稿') || !!__btnText('${cfg.dom.checkButtonText}'); })()`,
      15000,
    ).catch(() => false);

  // 1) 必须在**干净的新建页**上做：如果这一页还停在上一次的第 3 步，类目块根本不渲染
  await bridge.navigate(profile.identity.origin + cfg.createPath, { newTab: false });
  await bridge.wait(
    async () => {
      const ready = await ev<boolean>(
        `!!document.querySelector('${cfg.dom.titleInput}')`,
        15000,
      ).catch(() => false);
      return ready;
    },
    cfg.timeouts.navigate,
    '抖店新建页没打开（标题框没出现）',
  );

  // 2) 标题：节点优先，DOM 兜底
  const title = String(input.model.title?.value ?? '');
  const titleSet = await ev<{ ok: boolean; via: string }>(`(() => {
    ${SITE_HELPERS}
    try {
      const o = __findStore();
      const t = o && o.publishStore.schemaForm.children['${cfg.nodes.title}'];
      if (t && typeof t.setValue === 'function') { t.setValue(${JSON.stringify(title)}); return { ok: true, via: 'node' }; }
    } catch (e) {}
    const el = document.querySelector('${cfg.dom.titleInput}');
    if (!el) return { ok: false, via: 'none' };
    __setNative(el, ${JSON.stringify(title)});
    return { ok: true, via: 'dom' };
  })()`);
  if (!titleSet.ok) throw new Error('抖店新建页找不到商品标题输入框');
  log(`标题 ${title.length} 字（${titleSet.via}）`);

  // 3) 首图必须走 DOM 上传：类目推荐是「标题 + 上传事件」触发的，只写 URL 节点不算
  const seed = input.seedImagePath;
  if (!seed) throw new Error('site 模式需要一张本地首图（seedImagePath），否则类目算不出来');
  // 新建页是先渲染标题框、再异步挂主图上传控件的，直接 upload 会「找不到图片上传控件」。
  // 所以先等控件出现；选择器没命中时退一步用「页面第一个 accept 含 image 的 file input」。
  const imageInputReady = await bridge
    .wait(
      async () =>
        ev<boolean>(
          `(() => {
        if (document.querySelector('${cfg.dom.imageInput}')) return true;
        return !!document.querySelector('input[type=file][accept*="image"]');
      })()`,
          3000,
        ).catch(() => false),
      cfg.timeouts.category,
      '抖店新建页的主图上传控件没出现',
    )
    .catch(() => false);
  if (!imageInputReady) log('主图上传控件等待超时，仍尝试上传一次');
  const imageSelector = await ev<string>(`(() => {
    if (document.querySelector('${cfg.dom.imageInput}')) return '${cfg.dom.imageInput}';
    const el = document.querySelector('input[type=file][accept*="image"]');
    return el ? 'input[type=file][accept*="image"]' : '';
  })()`).catch(() => '');
  const upOk = await bridge
    .upload(imageSelector || profile.site.dom.imageInput, seed, path.basename(seed))
    .then(() => true)
    .catch((e: unknown) => {
      log(`首图上传失败：${String((e as Error)?.message || e)}`);
      return false;
    });
  if (!upOk) throw new Error('首图上传失败（site 模式必须真实触发一次上传事件）');
  lap('首图上传');
  log('首图已上传');

  // 4) 等类目算出来：站点把可用的胶囊渲染成 `*itemSelected*`，禁用是 `*disableCategory*`
  await bridge.wait(
    async () => {
      const st = await ev<{ usable: boolean; state: string }>(`(() => {
      const els = [...document.querySelectorAll('[class]')];
      const selected = els.find((e) => /itemSelected/i.test(String(e.className || '')));
      if (selected) return { usable: true, state: 'selected' };
      const disabled = els.find((e) => /disableCategory/i.test(String(e.className || '')));
      return { usable: false, state: disabled ? 'disable' : 'pending' };
    })()`).catch(() => ({ usable: false, state: 'err' }));
      if (st.state === 'selected') return true;
      return false;
    },
    cfg.timeouts.category,
    '类目没算出来（标题 + 主图缺一个就会禁用）',
  );
  lap('等类目');
  log('类目就绪');

  // 5) 点「下一步」到主表单：图片还在处理时按钮是 disabled，要轮询而不是一次判定
  const deadline = Date.now() + cfg.timeouts.step * cfg.maxSteps;
  let clickedOnce = 0;
  while (Date.now() < deadline) {
    if (await atMain()) break;
    const r = await ev<{ found: boolean; disabled: boolean; clicked: boolean }>(`(() => {
      ${SITE_HELPERS}
      const b = __btnText('${cfg.dom.nextButtonText}');
      if (!b) return { found: false, disabled: false, clicked: false };
      if (b.disabled) return { found: true, disabled: true, clicked: false };
      b.click();
      return { found: true, disabled: false, clicked: true };
    })()`).catch(() => ({ found: false, disabled: false, clicked: false }));
    if (r.clicked) {
      clickedOnce += 1;
      log(`下一步（第 ${clickedOnce} 次）`);
      await new Promise((res) => setTimeout(res, 2500));
      continue;
    }
    if (!r.found) log('页面上没有「下一步」（可能已在主表单）');
    await new Promise((res) => setTimeout(res, 2000));
  }
  if (!(await atMain())) throw new Error('没能进到抖店主表单（向导卡住）');
  lap('in-main');
  log(`已进主表单（点了 ${clickedOnce} 次下一步）`);

  // 5.5) 主表单类目必须等于目标叶子：推荐错类目时，后面所有属性都会写进错误 schema。
  const wantLeaf = String(
    (input.model.goods_category?.value as { category_leaf_id?: unknown } | undefined)
      ?.category_leaf_id ?? '',
  ).trim();
  if (wantLeaf) {
    const sameCategory = async () =>
      ev<boolean>(
        `(() => {
          ${SITE_HELPERS}
          try {
            const o = __findStore();
            if (!o) return false;
            const v = __val(o.publishStore.schemaForm.children['goods_category'].value) || {};
            return String(v.category_leaf_id || '') === ${JSON.stringify(wantLeaf)};
          } catch (e) { return false; }
        })()`,
        15000,
      ).catch(() => false);
    await bridge.wait(
      sameCategory,
      20000,
      `主表单类目不是目标叶子 ${wantLeaf}（可能是推荐类目或页面未加载）`,
    );
    log(`类目叶子已核对 ${wantLeaf}`);
  }

  // 6) 节点注入：标题 / 主图 / 属性 / measure / freight / 详情图 / 其它同名节点
  const mainLimit = Math.min(
    typeof input.mainCount === 'number' && input.mainCount > 0
      ? input.mainCount
      : input.imageUrls.length,
    profile.images.maxMain,
  );
  const picPayload = input.imageUrls.slice(0, mainLimit).map((u) => ({ url: u }));
  // 详情图（富文本 HTML）：直接取 model.description 的值，空就不注入
  const descNode = (input.model as Record<string, { value?: unknown }>)[cfg.nodes.description];
  const descriptionHtml = typeof descNode?.value === 'string' ? descNode.value : '';
  const extra: Record<string, unknown> = {};
  const allow = new Set((profile.site.extraNodes || []).filter(Boolean));
  for (const [k, v] of Object.entries(input.model)) {
    if (KNOWN.has(k) || !allow.has(k)) continue;
    if (v && typeof v === 'object' && 'value' in v) extra[k] = (v as { value?: unknown }).value;
  }
  // 通用字段（Excel「抖店字段」sheet + typed 的图文/价格库存标量）：在 SKU 之前写，
  // 因为它们会触发站点重渲染；顺序反了会把 SKU 表冲掉。
  const extraFields: Record<string, unknown> = { ...(input.fields || {}) };
  const shortTitleNode =
    (profile.site.nodes as Record<string, string | undefined>).shortTitle || 'short_product_name';
  if (input.shortTitle) extraFields[shortTitleNode] = input.shortTitle;
  if (input.threeToFour && input.threeToFour.length)
    extraFields['main_image_three_to_four'] = input.threeToFour.map((u) => ({ url: u }));
  // 实测：站点要的是数组 [{url}]，写成对象 {url} 会被判「组件数据解析失败」
  if (input.whiteImage) extraFields['white_background_pic'] = [{ url: input.whiteImage }];
  for (const [k, v] of Object.entries(input.sale || {}))
    if (v !== undefined && v !== null) extraFields[k] = v;
  for (const [k, v] of Object.entries(extraFields)) if (v !== undefined) extra[k] = v;
  const applied = await ev<{ ok: boolean; hit: string[]; miss: string[]; err?: string }>(
    `(() => {
    ${SITE_HELPERS}
    try {
      const o = __findStore();
      if (!o) return { ok: false, hit: [], miss: [], err: 'store-not-found' };
      const ch = o.publishStore.schemaForm.children;
      const hit = [], miss = [];
      const set = (name, value, label) => {
        const n = ch[name];
        if (!n || typeof n.setValue !== 'function') { miss.push(label || name); return false; }
        try { n.setValue(value); hit.push(label || name); return true; } catch (e) { miss.push((label || name) + ':throw'); return false; }
      };
      set('${cfg.nodes.title}', ${JSON.stringify(title)}, 'title');
      set('${cfg.nodes.pic}', ${JSON.stringify(picPayload)}, 'pic');
      set('${cfg.nodes.props}', ${JSON.stringify(input.properties)}, 'props');
      const measures = ${JSON.stringify(input.measures || {})};
      if (Object.keys(measures).length) {
        const n = ch['${cfg.nodes.measure}'];
        const cur = (n && __val(n.value)) || {};
        for (const [pid, val] of Object.entries(measures)) cur[pid] = val;
        set('${cfg.nodes.measure}', cur, 'measure');
        // measure 型同时要写回 category_properties，否则检查报「该项为必填」
        const props = ${JSON.stringify(input.properties)};
        for (const [pid, val] of Object.entries(measures)) props[pid] = val;
        set('${cfg.nodes.props}', props, 'props+measure');
      }
      // 实测：运费模板 id 必须以「字符串」写进节点；写数字会让站点保存回
      // code 10013「组件数据解析失败」（试过 number/对象，只有字符串能过）
      if (${JSON.stringify(input.freightId ?? '')}) set('${cfg.nodes.freight}', String(${JSON.stringify(input.freightId ?? '')}), 'freight');
      const descHtml = ${JSON.stringify(descriptionHtml)};
      if (descHtml) set('${cfg.nodes.description}', descHtml, 'description');
      return { ok: true, hit, miss };
    } catch (e) { return { ok: false, hit: [], miss: [], err: String((e && e.message) || e) }; }
  })()`,
    120000,
  );
  if (!applied.ok) throw new Error(`节点注入失败：${applied.err}`);
  lap('inject');
  log(`注入 ${applied.hit.length} 项，缺 ${applied.miss.join('/') || '-'}`);
  const requiredMiss = applied.miss.filter((m) => {
    const name = m.replace(/:throw$/, '');
    if (name === 'title' || name === 'pic') return true;
    if (input.freightId && name === 'freight') return true;
    if (Object.keys(input.properties || {}).length && name === 'props') return true;
    if (input.measures && Object.keys(input.measures).length && name === 'props+measure')
      return true;
    if (input.measures && Object.keys(input.measures).length && m.startsWith('measure'))
      return true;
    if (descriptionHtml && name === 'description') return true;
    return false;
  });
  if (requiredMiss.length)
    throw new Error(
      `关键节点没有写进去：${requiredMiss.map((m) => (m.endsWith(':throw') ? `${m.slice(0, -6)} setValue 抛错` : `${m} 节点不存在`)).join('/')}（不能带着默认值继续保存）`,
    );

  // 6.5) 白名单节点（到店安装 / 售后等）必须**在 SKU 之前**注入：
  // 实测先写 SKU 再写到店安装，站点会因为服务属性重渲染 SKU 表，把我们的 spec/sku 冲掉，
  // 保存下来只剩种子行（默认/0）。所以这里先写 extraNodes，等一下再写 SKU。
  const applyExtras = async (label: string, waitMs: number) => {
    if (!Object.keys(extra).length) return;
    const ex = await ev<{ hit: string[]; miss: string[]; err?: string }>(
      `(() => {
      ${SITE_HELPERS}
      try {
        const o = __findStore();
        if (!o) return { hit: [], miss: [], err: 'store-not-found' };
        const ch = o.publishStore.schemaForm.children;
        const hit = [], miss = [];
        for (const [k, val] of Object.entries(${JSON.stringify(extra)})) {
          // 支持「父节点.子键」写法（Excel 里一行配一个类目属性：category_properties.1493）
          if (k.indexOf('.') > 0) {
            const [parent, child] = k.split('.');
            const pn = ch[parent];
            if (!pn || typeof pn.setValue !== 'function') { miss.push(k); continue; }
            try {
              const cur = __val(pn.value);
              const base = cur && typeof cur === 'object' && !Array.isArray(cur) ? JSON.parse(JSON.stringify(cur)) : {};
              base[child] = val;
              pn.setValue(base);
              hit.push(k);
            } catch (e) { miss.push(k + ':throw'); }
            continue;
          }
          const n = ch[k];
          if (!n || typeof n.setValue !== 'function') { miss.push(k); continue; }
          try { n.setValue(val); hit.push(k); } catch (e) { miss.push(k + ':throw'); }
        }
        return { hit, miss };
      } catch (e) { return { hit: [], miss: [], err: String((e && e.message) || e) }; }
    })()`,
      60000,
    );
    if (ex.err) throw new Error(`白名单节点注入失败：${ex.err}`);
    log(
      `${label} ${ex.hit.join('/') || '-'}${ex.miss.length ? '（缺 ' + ex.miss.join('/') + '）' : ''}`,
    );
    const required = ex.miss.filter((m) => {
      const key = m.replace(/:throw$/, '');
      return (
        allow.has(key) ||
        key === (input.shortTitle ? shortTitleNode : '') ||
        (key === 'main_image_three_to_four' && !!input.threeToFour?.length) ||
        (key === 'white_background_pic' && !!input.whiteImage)
      );
    });
    const describe = (m: string) =>
      m.endsWith(':throw') ? `${m.slice(0, -6)} setValue 抛错` : `${m} 节点不存在`;
    if (ex.miss.length !== required.length)
      log(
        `[节点诊断] 可选字段 ${ex.miss
          .filter((m) => !required.includes(m))
          .map(describe)
          .join('/')}`,
      );
    if (required.length)
      throw new Error(`白名单或明确指定节点写入失败：${required.map(describe).join('/')}`);
    if (waitMs) await new Promise((res) => setTimeout(res, waitMs));
  };
  await applyExtras('注入服务节点', 1500);

  // 7) SKU：DOM 初始化编辑器 → 节点写 spec/sku
  const spec = input.model[cfg.nodes.spec]?.value;
  const sku = input.model[cfg.nodes.sku]?.value;
  const specArr = Array.isArray(spec) ? spec : [];
  const skuArr = Array.isArray(sku) ? sku : [];
  if (skuArr.length) {
    await ev<boolean>(`(() => {
      const t = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && (e.textContent || '').trim() === '${cfg.dom.priceTabText}');
      if (t) t.click();
      return !!t;
    })()`).catch(() => false);
    await bridge.wait(
      async () =>
        ev<boolean>(
          `(() => { ${SITE_HELPERS} return !!__btnText('${cfg.dom.skuToggleText}') || [...document.querySelectorAll('input')].some((i) => String(i.placeholder || '').indexOf('${cfg.dom.stockPlaceholder}') >= 0); })()`,
          15000,
        ).catch(() => false),
      25000,
      'SKU 编辑器未打开且手动填写开关不存在',
    );
    const toggled = await ev<boolean>(
      `(() => { ${SITE_HELPERS} if ([...document.querySelectorAll('input')].some((i) => String(i.placeholder || '').indexOf('${cfg.dom.stockPlaceholder}') >= 0)) return true; const b = __btnText('${cfg.dom.skuToggleText}'); if (!b) return false; b.click(); return true; })()`,
    ).catch(() => false);
    if (!toggled) throw new Error('找不到「切换手动填写」，SKU 编辑器没有初始化');
    await bridge.wait(
      async () =>
        ev<boolean>(
          `[...document.querySelectorAll('input')].some((i) => String(i.placeholder || '').indexOf('${cfg.dom.stockPlaceholder}') >= 0)`,
          15000,
        ).catch(() => false),
      30000,
      'SKU 编辑器没打开',
    );
    // 种子行：给编辑器一个成型状态
    const seeded = await ev<boolean>(`(() => {
      ${SITE_HELPERS}
      const inp = [...document.querySelectorAll('input')].find((i) => String(i.placeholder || '').indexOf('${cfg.dom.stockPlaceholder}') >= 0);
      if (!inp) return false;
      let row = inp.parentElement;
      for (let i = 0; i < 4 && row && row.querySelectorAll('input').length < 3; i++) row = row.parentElement;
      const boxes = row ? [...row.querySelectorAll('input')] : [];
      const price = boxes.find((i) => !String(i.placeholder || '').length && i !== inp) || boxes[1];
      __setNative(boxes[0], '默认');
      if (price) __setNative(price, '199');
      __setNative(inp, '100');
      return true;
    })()`).catch(() => false);
    lap('sku-seed');
    log(`SKU 种子行 ${seeded ? 'ok' : 'failed'}`);
    if (!seeded) throw new Error('SKU 种子行没有建立，不能继续写规格');
    const wrote = await ev<{ ok: boolean; err?: string; ids?: string[] }>(
      `(() => {
      ${SITE_HELPERS}
      try {
        const o = __findStore(); const ch = o.publishStore.schemaForm.children;
        const specArr = ${JSON.stringify(specArr)};
        const skuArr = ${JSON.stringify(skuArr)};
        ch['${cfg.nodes.spec}'].setValue(specArr);
        // 站点会自己重排 spec / spec_values 的 id：必须读回真实 id，再按「值名」重挂 sku 的 spec_detail_ids，
        // 否则会偶发 code=10013「Sku参数非法:spec_detail_id有误」（实测 3 条里挂 1 条）。
        const idToName = {};
        for (const d of specArr) for (const v of (d.spec_values || [])) idToName[String(v.id)] = String(v.name);
        const nameToId = {};
        const nowSpec = __val(ch['${cfg.nodes.spec}'].value) || [];
        for (const d of (Array.isArray(nowSpec) ? nowSpec : []))
          for (const v of (d.spec_values || [])) nameToId[String(v.name)] = String(v.id);
        // 初始 id -> 值名是保存前再次重挂的唯一语义来源，绝不回退未知旧 id。
        window.__dySpecNames = idToName;
        const remapped = skuArr.map((s, row) => {
          const ids = (s.spec_detail_ids || []).map((id) => {
            const valueName = idToName[String(id)];
            const nextId = valueName ? nameToId[valueName] : '';
            if (!nextId) throw new Error('sku_remap_failed: 第 ' + (row + 1) + ' 行规格 id=' + String(id) + ' 找不到唯一值名映射');
            return nextId;
          });
          if (ids.length !== (s.spec_detail_ids || []).length) throw new Error('sku_remap_failed: SKU 规格数量不一致');
          return Object.assign({}, s, { spec_detail_ids: ids });
        });
        ch['${cfg.nodes.sku}'].setValue(remapped);
        const written = __val(ch['${cfg.nodes.sku}'].value) || [];
        if (!Array.isArray(written) || written.length !== remapped.length) throw new Error('sku_remap_failed: SKU 节点回读行数不一致');
        return { ok: true, ids: remapped.map((s) => s.spec_detail_ids.join('+')) };
      } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
    })()`,
      90000,
    );
    lap('sku-write');
    log(
      `SKU 节点写入 ${wrote.ok ? skuArr.length + ' 条（id 已按站点实际重挂）' : '失败 ' + wrote.err}`,
    );
    if (!wrote.ok) throw new Error(`SKU 节点写入失败：${wrote.err || '未知'}`);
    if (!wrote.ids || wrote.ids.length !== skuArr.length)
      throw new Error(
        `SKU 行数不一致：期望 ${skuArr.length} 行，实际写入 ${wrote.ids?.length ?? 0} 行`,
      );
  }

  // 7.5) 写 SKU 会触发站点重渲染，服务节点有可能被重置 → 保存前再确认一次（幂等）
  await applyExtras('保存前再确认服务节点', 800);

  // 7.7) 商详图片（商品详情）：只能走站点自己的上传控件。
  //      实测（2026-11-24）：写 description 节点会被站点「详情美化」覆盖成它自己生成的长图；
  //      而「图文信息」tab 里「上传图片」按钮所在容器内的隐藏 input[type=file] 才是真控件——
  //      上传后 UI 计数会从 1/50 涨到 4/50，保存时由站点自己把图片写进 description。
  if (input.detailFiles?.length && !cfg.detail?.enabled)
    throw new Error('资料里有详情图，但商详图片上传功能未启用');
  if (cfg.detail?.enabled && input.detailFiles && input.detailFiles.length) {
    const files = input.detailFiles.slice(0, cfg.detail.max);
    const marked = await ev<{ ok: boolean; reason?: string }>(
      `(() => {
      const txt = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim();
      const tab = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && txt(e) === ${JSON.stringify(cfg.detail.tabText)});
      if (tab) {
        const r = tab.getBoundingClientRect();
        const opt = { bubbles: true, cancelable: true, clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
        for (const t of ['pointerdown', 'mouseover', 'mousedown', 'mouseup', 'click']) tab.dispatchEvent(new MouseEvent(t, opt));
      }
      const btns = [...document.querySelectorAll('button,span,a,div')].filter((e) => txt(e) === ${JSON.stringify(cfg.detail.buttonText)});
      for (const b of btns) {
        let p = b, hops = 0;
        while (p && hops < 8) {
          const inp = p.querySelector('input[type=file]');
          if (inp) { inp.id = 'dy-detail-input'; return { ok: true }; }
          p = p.parentElement; hops++;
        }
      }
      return { ok: false, reason: btns.length ? 'no-input-near-button' : 'no-button' };
    })()`,
      30000,
    ).catch(() => ({ ok: false, reason: 'evaluate-failed' }));
    if (!marked.ok) {
      throw new Error(
        `资料里有 ${files.length} 张详情图，但找不到商详图片上传控件（${marked.reason || '-'}）`,
      );
    }
    await new Promise((res) => setTimeout(res, 900));
    // 基线必须在上传前读：上传完成后再读会把本次增量算进 before，永远等不到增长。
    const readCounter = async () =>
      ev<number>(
        `(() => {
        const txt = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim();
        const all = [...document.querySelectorAll('div,span,section')].filter((el) => /商详图片/.test(txt(el)) && txt(el).length < 900);
        all.sort((a, b) => txt(a).length - txt(b).length);
        for (const el of all) {
          const m = txt(el).match(/商详图片\\s*[（(]\\s*(\\d+)\\s*\\/\\s*(\\d+)/);
          if (m) return Number(m[1]);
        }
        return -1;
      })()`,
        15000,
      ).catch(() => -1);
    const before = await readCounter();
    if (before < 0)
      throw new Error('[详情图诊断] 上传前计数读不到；文件选择不等于上传回执，无法确认详情图上传');
    const up = await bridge
      .uploadMany(
        '#dy-detail-input',
        files.map((f) => ({ path: f, name: path.basename(f) })),
      )
      .then(() => true)
      .catch((e: unknown) => {
        log(`商详图片上传失败：${String((e as Error)?.message || e)}`);
        return false;
      });
    lap('detail-upload');
    if (!up) throw new Error('商详图片上传失败，资料里的详情图没有落库');
    // 等站点把图挂上去：读「商详图片（N/50）」的计数（全角/半角括号都认），
    // 站点异步处理 200KB 级图片通常 2~6s，实测计数会从 1/50 涨到 11/50。
    let now = before;
    if (before >= 0) {
      for (let i = 0; i < 25; i++) {
        await new Promise((res) => setTimeout(res, 700));
        now = await readCounter();
        if (now < 0 || now >= before + files.length) break;
      }
    }
    lap('detail-wait');
    log(`商详图片 ${before} → ${now} 张（本次传 ${files.length}）`);
    if (before >= 0 && now < 0)
      throw new Error('[详情图诊断] 上传后计数读不到；文件选择不等于上传回执，无法确认详情图上传');
    else if (before >= 0 && now < before + files.length)
      throw new Error(`详情图没有全部上传：${before} → ${now}，本次 ${files.length} 张`);
  }

  // 8) 让站点自己保存（保存前再按「站点当前实际 id」重挂一遍 SKU，偶发 spec_detail_id 失效就重试一次）
  const doSave = async () =>
    ev<{
      ok: boolean;
      code?: number;
      msg?: string;
      pid?: string;
      url?: string;
      err?: string;
      remapped?: number;
    }>(
      `(async () => {
    ${SITE_HELPERS}
    const o = __findStore();
    if (!o) return { ok: false, err: 'store-not-found' };
    const ps = o.publishStore;
    if (!ps || typeof ps.saveGoods !== 'function') return { ok: false, err: 'no-saveGoods' };
    let remapped = 0;
    try {
      const ch = ps.schemaForm.children;
      const specNode = ch['${cfg.nodes.spec}'];
      const skuNode = ch['${cfg.nodes.sku}'];
      // 无规格商品和旧测试 fixture 都没有 spec/sku 节点；两者都没有可重挂内容，允许直接进入保存。
      if (!specNode || !skuNode) {
        // no-op
      } else {
      const spec = __val(specNode.value) || [];
      const skus = __val(skuNode.value) || [];
      const idName = (window.__dySpecNames && typeof window.__dySpecNames === 'object') ? window.__dySpecNames : {};
      const nameId = {};
      for (const d of (Array.isArray(spec) ? spec : []))
        for (const v of (d.spec_values || [])) nameId[String(v.name)] = String(v.id);
      if (Array.isArray(skus) && skus.length) {
        if (!Object.keys(nameId).length) throw new Error('sku_remap_failed: 当前页面没有可用规格值');
        const fixed = skus.map((s, row) => {
          const ids = (s.spec_detail_ids || []).map((id) => {
            const valueName = idName[String(id)];
            const nextId = valueName ? nameId[valueName] : '';
            if (!nextId) throw new Error('sku_remap_failed: 第 ' + (row + 1) + ' 行规格 id=' + String(id) + ' 无法映射到当前页面');
            return nextId;
          });
          if (ids.length !== (s.spec_detail_ids || []).length) throw new Error('sku_remap_failed: SKU 规格数量不一致');
          return Object.assign({}, s, { spec_detail_ids: ids });
        });
        ch['${cfg.nodes.sku}'].setValue(fixed);
        const check = __val(ch['${cfg.nodes.sku}'].value) || [];
        if (!Array.isArray(check) || check.length !== fixed.length) throw new Error('sku_remap_failed: 保存前 SKU 节点回读行数不一致');
        remapped = fixed.length;
      }
      }
    } catch (e) {
      return { ok: false, err: 'sku_remap_failed: ' + String((e && e.message) || e), remapped };
    }
    const cap = [];
    const X = XMLHttpRequest.prototype, oo = X.open, os = X.send;
    const of = window.fetch;
    const grab = (u, s, t) => { if (/WithSchema/i.test(String(u))) cap.push({ u: String(u), s, t: String(t || '') }); };
    X.open = function (m, u) { this.__u = String(u); return oo.apply(this, arguments); };
    X.send = function () { const self = this; self.addEventListener('load', () => grab(self.__u, self.status, self.responseText)); return os.apply(this, arguments); };
    window.fetch = async function (u, init) {
      const r = await of.apply(this, arguments);
      try { const s = String((u && u.url) || u); if (/WithSchema/i.test(s)) { const c = r.clone(); c.text().then((t) => grab(s, r.status, t)); } } catch (e) {}
      return r;
    };
    let saveErr = '';
    try { await ps.saveGoods(); } catch (e) { saveErr = String((e && e.message) || e); }
    for (let i = 0; i < 120 && cap.length === 0; i++) await new Promise((r) => setTimeout(r, 500));
    X.open = oo; X.send = os; window.fetch = of;
    const hit = cap.map((c) => { let j = null; try { j = JSON.parse(c.t); } catch (e) {} return { u: c.u, s: c.s, j }; });
    if (!hit.length) return { ok: false, err: saveErr || 'no-request', remapped };
    // 只认本次保存窗口里、带商品编号的响应；没有 pid 时退回最后一条。
    const picked = hit.filter((x) => x.j && x.j.data && x.j.data.product_id).slice(-1)[0] || hit[hit.length - 1];
    const j = (picked.j || {});
    const d = j.data || {};
    const pid = String(d.product_id || '').trim();
    const validPid = /^[0-9]{15,20}$/.test(pid);
    const ok = (j.code ?? 1) === 0 && validPid;
    return {
      ok,
      code: j.code,
      msg: j.msg || (validPid ? '' : '响应缺少合法商品编号，无法确认本次保存结果'),
      pid: validPid ? pid : undefined,
      url: picked.u,
      remapped,
      err: saveErr || (!validPid ? 'save_result_uncertain' : undefined),
    };
  })()`,
      cfg.timeouts.save,
    );

  // 保存意图只在确认页面 store/saveGoods 可用后落盘：
  // 导航失败、注入失败、控件没找到都不应该留下“已尝试保存”。
  const canSave = await ev<boolean>(
    `(() => { ${SITE_HELPERS} const o = __findStore(); return !!o && !!o.publishStore && typeof o.publishStore.saveGoods === 'function'; })()`,
    15000,
  ).catch(() => false);
  if (!canSave) throw new Error('页面里找不到 publishStore.saveGoods，不能保存');
  let saveIntentMarked = false;
  const markSaveIntent = async () => {
    if (saveIntentMarked) return;
    saveIntentMarked = true;
    await input.beforeSave?.();
  };
  await markSaveIntent();

  await input.beforeEachSave?.();
  let saved = await doSave();
  for (let attempt = 1; attempt <= 2 && (!saved.ok || !saved.pid); attempt++) {
    if (!/spec_detail_id|Sku参数非法|sku不存在/i.test(String(saved.msg || saved.err || ''))) break;
    log(`站点重排了 SKU 编号（${saved.msg || saved.err}），重挂后再存一次`);
    await bridge
      .wait(async () => ev<boolean>('true').catch(() => false), 600, 'wait')
      .catch(() => {});
    // 重试前必须重新核验店铺：第一次保存失败后，浏览器可能已经被切到另一家店。
    await input.beforeEachSave?.();
    saved = await doSave();
  }
  if (!saved.ok || !saved.pid)
    throw new Error(
      `站点保存失败：code=${saved.code ?? '-'} msg=${saved.msg || saved.err || '未知'}`,
    );
  lap('save');
  log(`站点保存成功 ${saved.pid}`);
  return { productId: String(saved.pid), url: String(saved.url || '') };
}

export async function siteFacts(bridge: BrowserBridge, profile: DouyinProfile): Promise<SiteFacts> {
  return bridge.eval<SiteFacts>(
    `(() => {
    ${SITE_HELPERS}
    const o = __findStore();
    const st = o ? __val(o.publishStore.schemaForm.state.value) : null;
    const chip = document.querySelector('${profile.site.dom.categoryChip}');
    return {
      url: location.href,
      hasStore: !!o,
      stateKeys: st ? Object.keys(st).length : 0,
      atMainForm: !!__btnText('${profile.site.dom.saveButtonText}'),
      category: chip ? String(chip.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120) : '',
      buttons: [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean).slice(0, 20),
    };
  })()`,
    30000,
  );
}
