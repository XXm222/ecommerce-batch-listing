/**
 * 抖店「价格库存 / 发货售后」直接写站点表单节点，不点输入框。
 *
 * 为什么不点 DOM：
 *   - 抖店价格库存表是站点自己维护的 `schemaForm` 状态树渲染出来的，DOM 只是投影；
 *     手点输入框一旦遇到站点重渲染（切规格、加行、改维度）就丢值；
 *   - 多规格（50+ SKU）用坐标点格子根本不可行，节点一次 `setValue` 就能整表写入。
 *
 * 三条实测硬约束（踩过，别再改回去）：
 *   1. SKU 编辑器必须先由 DOM 点一次「切换手动填写」初始化，否则节点写进去站点不认；
 *   2. `freight_id` 必须是**字符串**，写数字 → `code 10013 组件数据解析失败`；
 *   3. 站点会自己重排 `spec_values[].id`：写完 spec 必须读回真实 id，按「值名」重挂
 *      `sku_detail[].spec_detail_ids`，否则偶发 `10013 Sku参数非法:spec_detail_id有误`。
 *
 * 成功判据不在这里：本站 `saveGoods()` 不校验必填，真正的「填完了」要看
 * `POST /product/tproduct/asyncCheck` 返 `code 0`（见 douyin-api-draft 的 check）。
 */
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError } from '../execution';
import { SITE_HELPERS } from './douyin-site-save';
import type { DouyinProfile } from './douyin-profile';

export interface SpecDim {
  id: string;
  is_default?: boolean;
  name: string;
  spec_values: Array<{ id: string; name: string }>;
}

/** 页面上是否已经有库存输入框 = SKU 编辑器已初始化 */
const hasStockInput = (ph: string): string =>
  `[...document.querySelectorAll('input')].some((i) => String(i.placeholder || '').indexOf(${JSON.stringify(ph)}) >= 0)`;

/**
 * 写白名单节点（发货时效 / 限购 / 到店安装 / 售后 …）。
 * 支持 `父节点.子键` 写法，用于逐个类目属性注入。
 */
export async function writeStoreFields(
  bridge: BrowserBridge,
  profile: DouyinProfile,
  fields: Record<string, unknown>,
): Promise<{ hit: string[]; miss: string[] }> {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined && v !== null);
  if (!entries.length) return { hit: [], miss: [] };
  const res = await bridge.eval<{ hit: string[]; miss: string[]; err?: string }>(
    `(() => {
    ${SITE_HELPERS}
    try {
      const o = __findStore();
      if (!o || !o.publishStore || !o.publishStore.schemaForm)
        return { hit: [], miss: [], err: 'store-not-found' };
      const ch = o.publishStore.schemaForm.children;
      const hit = [], miss = [];
      for (const [k, val] of Object.entries(${JSON.stringify(Object.fromEntries(entries))})) {
        if (k.indexOf('.') > 0) {
          const i = k.indexOf('.');
          const parent = k.slice(0, i), child = k.slice(i + 1);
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
  if (res.err)
    throw new ExecutionError(
      'form_changed',
      `写站点字段失败：${res.err}（页面还停在新建页吗？）`,
      'inspect_form',
      true,
      { fields: Object.keys(fields) } as unknown as Record<string, unknown>,
    );
  return res;
}

/**
 * 把整张规格/价格/库存表写进站点状态树。
 * @returns 每条 SKU 最终生效的 spec_detail_ids（按站点重排后的真实 id）
 */
export async function writeStoreSkus(
  bridge: BrowserBridge,
  profile: DouyinProfile,
  input: { spec: SpecDim[]; sku: Array<Record<string, unknown>>; log?: (m: string) => void },
): Promise<{ ids: string[] }> {
  const skuArr = input.sku || [];
  if (!skuArr.length) return { ids: [] };
  const specArr = input.spec || [];
  const log = input.log || (() => {});
  const ph = profile.site.dom.stockPlaceholder;

  // 1) 先在「价格库存」tab 上；没有库存框就先点 tab（不点任何输入框）
  await bridge
    .eval<boolean>(
      `(() => {
      ${SITE_HELPERS}
      if (${hasStockInput(ph)}) return true;
      const t = [...document.querySelectorAll('*')].find(
        (e) => e.children.length === 0 && (e.textContent || '').trim() === ${JSON.stringify(profile.site.dom.priceTabText)},
      );
      if (!t) return false;
      const r = t.getBoundingClientRect();
      const opt = { bubbles: true, cancelable: true, clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
      for (const k of ['pointerdown', 'mouseover', 'mousedown', 'mouseup', 'click']) t.dispatchEvent(new MouseEvent(k, opt));
      return true;
    })()`,
      20000,
    )
    .catch(() => false);

  await bridge.wait(
    async () =>
      bridge
        .eval<boolean>(
          `(() => { ${SITE_HELPERS} return ${hasStockInput(ph)} || !!__btnText(${JSON.stringify(profile.site.dom.skuToggleText)}); })()`,
          15000,
        )
        .catch(() => false),
    25000,
    '抖店价格库存区没出现「切换手动填写」或库存框（页面可能没进主表单）',
  );

  // 2) 编辑器初始化：只在还没出现库存框时点一次「切换手动填写」
  const init = await bridge.eval<{ ok: boolean; via: string; buttons?: string[] }>(
    `(() => {
    ${SITE_HELPERS}
    if (${hasStockInput(ph)}) return { ok: true, via: 'already' };
    const b = __btnText(${JSON.stringify(profile.site.dom.skuToggleText)});
    if (!b) {
      const buttons = [...document.querySelectorAll('button')].map((x) => (x.innerText || '').trim()).filter(Boolean).slice(0, 20);
      return { ok: false, via: 'none', buttons };
    }
    const r = b.getBoundingClientRect();
    const opt = { bubbles: true, cancelable: true, clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
    for (const k of ['pointerdown', 'mouseover', 'mousedown', 'mouseup', 'click']) b.dispatchEvent(new MouseEvent(k, opt));
    return { ok: true, via: 'toggle' };
  })()`,
    20000,
  );
  if (!init.ok)
    throw new ExecutionError(
      'form_changed',
      `价格库存区没找到「${profile.site.dom.skuToggleText}」入口（页面按钮：${(init.buttons ?? []).slice(0, 8).join('、') || '未知'}），SKU 编辑器无法初始化。`,
      'inspect_form',
      true,
      { buttons: init.buttons ?? [] } as unknown as Record<string, unknown>,
    );
  if (init.via === 'toggle') {
    await bridge.wait(
      async () => bridge.eval<boolean>(hasStockInput(ph), 15000).catch(() => false),
      30000,
      '点了「切换手动填写」但库存输入框没出现，SKU 编辑器没打开',
    );
    await delay(400);
  }

  // 3) 种子行：编辑器需要一个成型状态，站点才会接受整表 setValue
  const seeded = await bridge.eval<boolean>(
    `(() => {
    ${SITE_HELPERS}
    const inp = [...document.querySelectorAll('input')].find((i) => String(i.placeholder || '').indexOf(${JSON.stringify(ph)}) >= 0);
    if (!inp) return false;
    let row = inp.parentElement;
    for (let i = 0; i < 4 && row && row.querySelectorAll('input').length < 3; i++) row = row.parentElement;
    const boxes = row ? [...row.querySelectorAll('input')] : [];
    const price = boxes.find((i) => !String(i.placeholder || '').length && i !== inp) || boxes[1];
    __setNative(boxes[0], '默认');
    if (price) __setNative(price, '199');
    __setNative(inp, '100');
    return true;
  })()`,
    20000,
  ).catch(() => false);
  log(`SKU 种子行 ${seeded ? 'ok' : 'failed'}`);

  // 4) 写 spec → 读回站点真实 id → 按值名重挂 sku → 写 sku
  const wrote = await bridge.eval<{ ok: boolean; err?: string; ids?: string[]; rows?: number }>(
    `(() => {
    ${SITE_HELPERS}
    try {
      const o = __findStore();
      if (!o || !o.publishStore || !o.publishStore.schemaForm)
        return { ok: false, err: 'store-not-found' };
      const ch = o.publishStore.schemaForm.children;
      const specName = ${JSON.stringify(profile.site.nodes.spec)};
      const skuName = ${JSON.stringify(profile.site.nodes.sku)};
      if (!ch[specName] || typeof ch[specName].setValue !== 'function')
        return { ok: false, err: 'spec 节点不存在:' + specName };
      if (!ch[skuName] || typeof ch[skuName].setValue !== 'function')
        return { ok: false, err: 'sku 节点不存在:' + skuName };
      const specArr = ${JSON.stringify(specArr)};
      const skuArr = ${JSON.stringify(skuArr)};
      ch[specName].setValue(specArr);
      const idToName = {};
      for (const d of specArr) for (const v of (d.spec_values || [])) idToName[String(v.id)] = String(v.name);
      const nameToId = {};
      const nowSpec = __val(ch[specName].value) || [];
      for (const d of (Array.isArray(nowSpec) ? nowSpec : []))
        for (const v of (d.spec_values || [])) nameToId[String(v.name)] = String(v.id);
      if (!Object.keys(nameToId).length) return { ok: false, err: 'spec 节点写完后读不到任何规格值' };
      const remapped = skuArr.map((s) => {
        const ids = (s.spec_detail_ids || []).map((id) => nameToId[idToName[String(id)] || ''] || String(id));
        return Object.assign({}, s, { spec_detail_ids: ids });
      });
      ch[skuName].setValue(remapped);
      const back = __val(ch[skuName].value) || [];
      const rows = Array.isArray(back) ? back.length : 0;
      return { ok: true, rows, ids: remapped.map((s) => s.spec_detail_ids.join('+')) };
    } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
  })()`,
    120000,
  );
  if (!wrote.ok)
    throw new ExecutionError(
      'form_changed',
      `SKU 节点写入失败：${wrote.err || '未知'}（站点状态树结构和适配器不一致）`,
      'inspect_form',
      true,
    );
  if (wrote.rows !== skuArr.length)
    throw new ExecutionError(
      'form_changed',
      `SKU 行数不一致：期望 ${skuArr.length} 行，站点实际接受 ${wrote.rows ?? 0} 行（价格库存会被写错，不能继续保存）`,
      'edit_product',
      true,
    );
  return { ids: wrote.ids || [] };
}
