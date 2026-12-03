/**
 * 抖店（fxg.jinritemai.com）页面脚本集。
 *
 * 全部按「文案锚点」定位，不依赖 CSS Modules 的哈希类名；所有写值都走原生 setter + input/change/blur，
 * 否则 React 受控组件不会更新状态。这些脚本通过 kimi-webbridge 的 evaluate 注入页面上下文执行，
 * 好处是签名（a_bogus）、cookie、secsdk 全由页面自己算——我们只在页面里点、填、读。
 *
 * 现场实测（2026-11，v3.11 抖店后台，载入于 /ffa/g/create）：
 *  1. 多店铺账号会先到「请选择店铺」，卡片是 div[class*=roleList] > div[class*=roleItem]。
 *  2. 发布商品是三段向导：
 *     第 1 段 主图（1 正面 + 4 辅助，input[type=file][accept="image/*"]，全隐藏）+ 标题 + 商品类目；
 *           类目不是树，是平台按标题/主图算出来的推荐胶囊，胶囊禁用时要「发起申请」走审核。
 *     第 2 段 图文信息（主图 5 张 + 详情图，另有 AI 生成）。
 *     第 3 段 主表单：基础信息（标题/导购短标题/类目属性）、图文信息、价格库存、服务与履约、其他信息。
 *  3. 底部按钮：`填写检查`、`预览`、`保存草稿`、`发布商品`。本适配器只点「保存草稿」。
 */

export interface DyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DyField {
  label: string;
  tag: string;
  type: string;
  value: string;
  placeholder: string;
  required: boolean;
  disabled: boolean;
  rect: DyRect;
}

export interface DyCategoryState {
  present: boolean;
  text: string;
  usable: boolean;
  appeal: boolean;
  tip: string;
}

export interface DySkuGrid {
  present: boolean;
  empty: boolean;
  headers: string[];
  rows: Array<{ label: string; inputs: Array<{ label: string; value: string }> }>;
}

export interface DyPageFacts {
  url: string;
  title: string;
  section: string;
  fields: DyField[];
  requiredMissing: string[];
  buttons: string[];
  category: DyCategoryState;
  sku: DySkuGrid;
  notices: string[];
  loginMarkers: boolean;
}

/** 注入一次的工具集：后面所有脚本都假设 window.__dy 已存在。 */
export const DY_PAGE_KIT = `
(() => {
  if (window.__dy) return 'exists';
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const visible = (e) => !!e && !!e.getClientRects && e.getClientRects().length > 0;
  const rectOf = (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };

  // 给一个输入框找人类看得懂的标签：placeholder / aria-label / label[for] / 往上找最近的短文本
  const labelOf = (el) => {
    const own = clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') || '');
    if (own) return own.slice(0, 60);
    if (el.id) {
      const l = document.querySelector('label[for="' + el.id + '"]');
      if (l) return clean(l.innerText).slice(0, 60);
    }
    let n = el.parentElement;
    for (let i = 0; n && i < 5; i += 1) {
      const t = clean(n.innerText);
      if (t && t.length <= 60) return t.slice(0, 60);
      n = n.parentElement;
    }
    return '';
  };

  // React 受控输入：必须用原型上的 setter 砸 value，再派发事件
  const setValue = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    // 抖店的 ecom-g-input 只有在“先聚焦、再走原生 setter、再 input/change/keyup/blur”时
    // 才会把值写回 React 状态；少了 focus 那一步，值会显示出来但一提交就丢。
    if (typeof el.focus === 'function') el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Process' }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    if (typeof el.blur === 'function') el.blur();
    return el.value;
  };

  const clickEl = (el) => {
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    // 抖店部分控件只有 pointerdown 才会进入 React 的受控交互链；三段 mouse 事件会静默无效。
    if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    return true;
  };

  const buttons = () => [...document.querySelectorAll('button')].filter(visible)
    .map((b) => ({ text: clean(b.innerText), disabled: !!b.disabled, rect: rectOf(b) }))
    .filter((b) => b.text);

  const fields = () => [...document.querySelectorAll('input,textarea,select')]
    .filter(visible)
    .filter((e) => (e.type || '').toLowerCase() !== 'hidden')
    .map((e) => ({
      label: labelOf(e), tag: e.tagName.toLowerCase(), type: (e.type || '').toLowerCase(),
      value: clean(e.value).slice(0, 80), placeholder: clean(e.getAttribute('placeholder') || ''),
      required: !!(e.closest('[class*=required],[class*=Required]')) && !clean(e.getAttribute('aria-label') || '').includes('选填'),
      disabled: !!e.disabled, rect: rectOf(e),
    }));

  const notices = () => {
    const pat = /(必填|请填写|请选择|不能为空|至少|最多|超出|失败|错误|异常|不符合|违规|风险|已下架|审核)/;
    return [...new Set([...document.querySelectorAll('div,span,p,label')]
      .filter((e) => visible(e) && !e.children.length)
      .map((e) => clean(e.innerText))
      .filter((t) => t && t.length <= 48 && pat.test(t)))].slice(0, 20);
  };

  const categoryState = () => {
    const area = document.querySelector('[class*=categorySelector]');
    if (!area) return { present: false, text: '', usable: false, appeal: false, tip: '' };
    const chip = area.querySelector('[class*=recommendContainer] > div');
    const cls = chip ? String(chip.className) : '';
    const tip = clean(area.innerText).slice(0, 200);
    return {
      present: true,
      text: chip ? clean(chip.innerText) : '',
      usable: !!chip && /itemSelected|itemNormal|normal__/.test(cls) && !/disableCategory/.test(cls),
      appeal: /发起申请/.test(tip),
      tip,
    };
  };

  const skuGrid = () => {
    const empty = document.querySelector('[class*=priceEmpty]');
    const heads = [...document.querySelectorAll('th,[role=columnheader],div,span')]
      .filter((e) => visible(e) && !e.children.length && /^(价格|库存|规格|编码|条码|重量)$/.test(clean(e.innerText)))
      .map((e) => clean(e.innerText));
    const rows = [...document.querySelectorAll('tr,[class*=skuRow],[class*=SkuRow]')]
      .filter(visible)
      .map((r) => ({
        label: clean(r.innerText).slice(0, 60),
        inputs: [...r.querySelectorAll('input')].filter(visible)
          .map((i) => ({ label: labelOf(i), value: clean(i.value) })),
      }))
      .filter((r) => r.inputs.length);
    return { present: !!empty || rows.length > 0, empty: !!empty, headers: [...new Set(heads)], rows: rows.slice(0, 40) };
  };

  window.__dy = { clean, visible, rectOf, labelOf, setValue, clickEl, buttons, fields, notices, categoryState, skuGrid };
  return 'ok';
})()
`;

/** 页面是不是还没登录（登录页特征）。 */
export const DY_IS_LOGIN_PAGE = `(() => {
  const t = document.body ? document.body.innerText : '';
  return /抖音电商后台|抖店登录/.test(document.title) || /手机登录|邮箱登录/.test(t) || /\\/login\\//.test(location.href);
})()`;

/** 页面必须同时有抖店正向登录标志；店铺名由主进程再做精确校验。 */
export const DY_LOGIN_EVIDENCE = `(() => {
  const text = (document.body && document.body.innerText) || '';
  const title = document.title || '';
  const loginPage = /抖音电商后台|抖店登录/.test(title) || /手机登录|邮箱登录|扫码登录/.test(text) || /\\/login\\//.test(location.href);
  const positive = /退出登录|退出店铺|切换店铺|店铺管理|商家后台|电商罗盘/.test(text);
  // 抖店首页把店名放在 headerShopName / shopTitle 里，文本还带「官方旗舰店 正常营业」徽标，
  // 所以先收集候选，再去掉已知徽标，最后挑最短的那个当真名。
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  // 保留原始文本，不加任何猜测性裁剪；店铺名与「官方旗舰店 / 正常营业」这类徽标
  // 是否连在一起，交给主进程用同一套归一化规则比对。
  const shopNames = [...document.querySelectorAll('[class*=shopTitle],[class*=shopName],[class*=ShopName],[class*=shop-name],[data-testid*=shop-name],[class*=headerShop]')]
    .filter((el) => el.getClientRects().length)
    .map((el) => clean(el.innerText || el.textContent))
    .filter((s) => s && s.length >= 2 && s.length <= 120);
  // 文本最短的通常是纯店名（headerShopName 里还带营业状态徽标）。
  const shopName = shopNames.slice().sort((a, b) => a.length - b.length)[0] || '';
  // 登录账号 uid：换账号就会变，可用来发现「浏览器里换成了另一个账号」。
  // 它只是账号级指纹，不能替代店铺编号，所以不能据此判定店铺身份。
  const uid = (() => {
    try { return String(localStorage.getItem('SYSTEM_LATEST_UID') || '').slice(0, 40); } catch { return ''; }
  })();
  return { origin: location.origin, loginPage, positive, shopName, shopNames, uid, text: text.slice(0, 8000) };
})()`;

/** 是不是「请选择店铺」页；不是就返回 null，是就返回卡片与可点坐标（中心点）。 */
export const DY_SHOP_PICKER = `(() => {
  const cards = [...document.querySelectorAll('div[class*=roleList] > div[class*=roleItem]')].filter((e) => e.getClientRects().length);
  if (!cards.length) return null;
  return cards.map((e, i) => {
    const r = e.getBoundingClientRect();
    return { i, name: (e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40),
      point: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } };
  });
})()`;

/** 店名旁边的小箭头：点它才展开店铺/账号菜单（点店名本身会被大导航层抢走）。 */
export const DY_SHOP_HEADER = `(() => {
  const vis = (e) => !!e && e.getClientRects().length > 0;
  const arrow = [...document.querySelectorAll('[class*=index_arrow]')].filter(vis)[0];
  const nameEl = [...document.querySelectorAll('[class*=headerShopName] [class*=userName]')].filter(vis)[0];
  if (!arrow || !nameEl) return null;
  const r = arrow.getBoundingClientRect();
  return {
    name: (nameEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40),
    arrow: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) },
  };
})()`;

/**
 * 页面上可见的「切换店铺 / 切换门店」入口。
 * 只认文案完全匹配的短元素：大导航层里也有这两个字，按包含匹配会点错。
 */
export const DY_SHOP_SWITCH_ENTRY = `(() => {
  const vis = (e) => !!e && e.getClientRects().length > 0;
  const hit = [...document.querySelectorAll('button,a,span,div,li')].filter((e) => {
    if (!vis(e)) return false;
    const t = (e.textContent || '').replace(/\\s+/g, '');
    if (t !== '切换店铺' && t !== '切换门店') return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.width < 240 && r.height > 0 && r.height < 80;
  })[0];
  if (!hit) return null;
  const r = hit.getBoundingClientRect();
  return {
    text: (hit.textContent || '').replace(/\\s+/g, '').trim(),
    point: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) },
  };
})()`;

/** 等第 1 段出现（标题输入框）；没出现返回 null，方便外面轮询。 */
export const DY_STEP1_READY = `(() => {
  const el = document.querySelector('input[placeholder*="字符"]');
  return el ? { ready: true, value: el.value } : null;
})()`;

export const DY_SET_TITLE = (title: string) => `(() => {
  ${DY_PAGE_KIT};
  const el = document.querySelector('input[placeholder*="字符"]');
  if (!el) return { ok: false, reason: 'no-title-input' };
  const before = el.value;
  const after = window.__dy.setValue(el, ${JSON.stringify(title)});
  return { ok: after === ${JSON.stringify(title)}, before, after };
})()`;

/**
 * 类目推荐是平台按标题 + 主图算出来的，传完图要等几秒才出现。
 * 这段脚本只读状态，调用方自己重试；`usable:false` 且 `appeal:true` 表示这个商品不属于店铺已开通类目。
 */
export const DY_READ_CATEGORY = `(() => {
  ${DY_PAGE_KIT};
  return window.__dy.categoryState();
})()`;

export const DY_CLICK_CATEGORY = `(() => {
  ${DY_PAGE_KIT};
  const chip = document.querySelector('[class*=categorySelector] [class*=recommendContainer] > div');
  if (!chip) return { ok: false, reason: 'no-chip' };
  window.__dy.clickEl(chip);
  return { ok: true, text: window.__dy.clean(chip.innerText) };
})()`;

/** 第 1/2 段底部的「下一步」：只认未禁用的真 <button>，返回中心点坐标。 */
export const DY_NEXT_BUTTON = `(() => {
  ${DY_PAGE_KIT};
  const label = (x) => x.text.replace(/\\s+/g, '');
  const all = window.__dy.buttons().filter((x) => /^下一步/.test(label(x)));
  const b = all.filter((x) => !x.disabled)[0];
  if (!b) return { found: all.length > 0, enabled: false, text: all.length ? all[0].text : '' };
  return { found: true, enabled: true, text: b.text,
    point: { x: b.rect.x + Math.round(b.rect.w / 2), y: b.rect.y + Math.round(b.rect.h / 2) } };
})()`;

/** 主表单体检：字段、必填缺失、类目、SKU 网格、提示。 */
export const DY_MAIN_FACTS = `(() => {
  ${DY_PAGE_KIT};
  const f = window.__dy.fields();
  return {
    url: location.href,
    title: document.title,
    section: (document.querySelector('[class*=active],[class*=Active]') || {}).innerText || '',
    fields: f,
    requiredMissing: f.filter((x) => x.required && !x.value).map((x) => x.label || x.placeholder).slice(0, 30),
    buttons: window.__dy.buttons().map((b) => (b.disabled ? '!' : '') + b.text),
    category: window.__dy.categoryState(),
    sku: window.__dy.skuGrid(),
    notices: window.__dy.notices(),
  };
})()`;

/** 按标签写值（文本 / 数字 / search 输入框都适用）。 */
export const DY_SET_BY_LABEL = (label: string, value: string) => `(() => {
  ${DY_PAGE_KIT};
  const want = ${JSON.stringify(label)};
  const cands = window.__dy.fields().filter((f) => !f.disabled && f.type !== 'radio' && f.type !== 'checkbox');
  const hit = cands.find((f) => f.label && (f.label === want || f.label.indexOf(want) >= 0))
    || cands.find((f) => f.placeholder && f.placeholder.indexOf(want) >= 0);
  if (!hit) return { ok: false, reason: 'not-found', label: want };
  const el = [...document.querySelectorAll('input,textarea')].filter(window.__dy.visible)
    .find((e) => window.__dy.labelOf(e) === hit.label && window.__dy.rectOf(e).x === hit.rect.x && window.__dy.rectOf(e).y === hit.rect.y);
  if (!el) return { ok: false, reason: 'detached' };
  const after = window.__dy.setValue(el, ${JSON.stringify(value)});
  return { ok: after === ${JSON.stringify(value)}, label: hit.label, after };
})()`;

/** 选单选 / 勾选，按文案点。 */
export const DY_PICK_BY_TEXT = (text: string) => `(() => {
  ${DY_PAGE_KIT};
  const want = ${JSON.stringify(text)};
  const labels = [...document.querySelectorAll('label,span,div,button')]
    .filter((e) => window.__dy.visible(e) && !e.children.length && window.__dy.clean(e.innerText) === want);
  const el = labels[labels.length - 1];
  if (!el) return { ok: false, reason: 'not-found' };
  window.__dy.clickEl(el);
  return { ok: true, text: want };
})()`;

/** 主表单里按标签点搜索型下拉（选类目属性），会等候选面板出现再点第一个匹配项。 */
export const DY_OPEN_ATTR = (label: string) => `(() => {
  ${DY_PAGE_KIT};
  const want = ${JSON.stringify(label)};
  const rows = [...document.querySelectorAll('input')].filter(window.__dy.visible);
  const el = rows.find((e) => window.__dy.labelOf(e).indexOf(want) >= 0);
  if (!el) return { ok: false, reason: 'not-found' };
  el.focus(); el.click();
  window.__dy.clickEl(el);
  return { ok: true, label: window.__dy.labelOf(el), rect: window.__dy.rectOf(el) };
})()`;

export const DY_PICK_OPTION = (text: string) => `(() => {
  ${DY_PAGE_KIT};
  const want = ${JSON.stringify(text)};
  const opt = [...document.querySelectorAll('[role=option],li,[class*=option],[class*=Option],[class*=item]')]
    .filter((e) => window.__dy.visible(e) && !e.children.length && window.__dy.clean(e.innerText) === want)[0];
  if (!opt) return { ok: false, reason: 'option-not-found' };
  window.__dy.clickEl(opt);
  return { ok: true, text: want };
})()`;

/** 打开价格库存区（空态要先「切换手动填写」才会出现价格/库存输入框）。 */
export const DY_OPEN_SKU = `(() => {
  ${DY_PAGE_KIT};
  const want = ['切换手动填写', '设置规格', '添加规格', '批量设置'];
  const all = window.__dy.buttons();
  for (const w of want) {
    const hit = all.find((b) => b.text.replace(/\\s+/g, '') === w && !b.disabled);
    if (!hit) continue;
    const el = [...document.querySelectorAll('button')].filter(window.__dy.visible)
      .find((e) => window.__dy.clean(e.innerText).replace(/\\s+/g, '') === w);
    if (el) { window.__dy.clickEl(el); return { ok: true, clicked: w, rect: hit.rect }; }
  }
  return { ok: false, reason: 'no-sku-entry', buttons: all.map((b) => b.text).slice(0, 30) };
})()`;

/**
 * 填单规格的「规格值 / 价格 / 库存」。
 * 现场实测（手动填写模式）：同一行从左到右是 规格值框 → 价格框 → 库存框（placeholder「请输入库存」）
 * → ERP 编码 → 条形码；再下面才是「折扣」和「¥ 元」的单买价。
 */
export const DY_SET_PRICE_STOCK = (spec?: string, price?: string, stock?: string) => `(() => {
  ${DY_PAGE_KIT};
  const ins = [...document.querySelectorAll('input')].filter(window.__dy.visible).filter((e) => !e.disabled);
  const rect = (e) => window.__dy.rectOf(e);
  const has = (e, re) => re.test(window.__dy.clean(e.getAttribute('placeholder') || '') + ' ' + window.__dy.labelOf(e));
  const stockEl = ins.find((e) => has(e, /库存/)) || null;
  let row = stockEl ? ins.filter((e) => Math.abs(rect(e).y - rect(stockEl).y) <= 12) : [];
  let priceEl = row.filter((e) => rect(e).x < rect(stockEl).x).sort((a, b) => rect(b).x - rect(a).x)[0] || null;
  if (!priceEl) priceEl = ins.find((e) => has(e, /价格|¥/)) || null;
  if (!priceEl) return { ok: false, reason: 'no-price-input', placeholders: ins.map((e) => e.getAttribute('placeholder') || '').slice(0, 20) };
  const specEl = row.filter((e) => rect(e).x < rect(priceEl).x).sort((a, b) => rect(b).x - rect(a).x)[0] || null;

  const out = { ok: true, spec: null, price: null, stock: null, hasSpec: !!specEl, hasStock: !!stockEl };
  if (specEl && ${JSON.stringify(spec ?? '')} !== '') out.spec = window.__dy.setValue(specEl, ${JSON.stringify(spec ?? '')});
  if (${JSON.stringify(price ?? '')} !== '') out.price = window.__dy.setValue(priceEl, ${JSON.stringify(price ?? '')});
  if (stockEl && ${JSON.stringify(stock ?? '')} !== '') out.stock = window.__dy.setValue(stockEl, ${JSON.stringify(stock ?? '')});
  return out;
})()`;

/** 只点「保存草稿」；页面上有「发布商品」按钮时也绝不点它。 */
/** 挂网络钩子：只记录响应体里出现 product_id / productId 的 JSON（最多 30 条，新到旧读取）。 */
export const DY_NET_HOOK = `(() => {
  // 先确保数组存在：旧版本钩子可能已经设过 __dyNetHooked，但那时还没有 __dyNetIds。
  // 早期 return 会让新逻辑永远拿不到数组（界面里复跑时踩过这个坑）。
  window.__dyNetIds = window.__dyNetIds || [];
  window.__dyNetBodies = window.__dyNetBodies || [];
  if (window.__dyNetHooked) return 'already-kept';
  window.__dyNetHooked = true;
  const take = (text) => {
    const hits = String(text || '').match(/[?&](?:product_id|productId|goods_id|goodsId)=(\\d{6,})/g) || [];
    const bodyHits = String(text || '').match(/"?(?:product_id|productId|goods_id|goodsId)"?\\s*[:=]\\s*"?\\d{6,}/g) || [];
    for (const part of [...hits, ...bodyHits]) {
      const m = part.match(/\\d{6,}/);
      if (m && !window.__dyNetIds.includes(m[0])) window.__dyNetIds.push(m[0]);
    }
  };
  const keep = (url, text) => {
    try {
      const u = String(url || '');
      take(u); take(text);
      if (!/(product|goods|draft|commit|save)/i.test(u)) return;
      window.__dyNetBodies.push({ url: u.slice(0, 300), body: String(text || '').slice(0, 2000) });
      if (window.__dyNetBodies.length > 40) window.__dyNetBodies.shift();
    } catch {}
  };
  const of = window.fetch;
  window.fetch = async (...args) => {
    const res = await of(...args);
    try { keep(args[0] && (args[0].url || args[0]), await res.clone().text()); } catch {}
    return res;
  };
  const xopen = XMLHttpRequest.prototype.open;
  const xsend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try { this.__dyUrl = url; } catch {}
    return xopen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    try { take(this.__dyUrl); } catch {}
    this.addEventListener('load', () => { try { keep(this.__dyUrl, this.responseText || ''); } catch {} });
    return xsend.apply(this, args);
  };
  // 钩子必须能摘掉：不摘的话页面里的 fetch/XHR 会一直被包着，
  // 同一标签页后续的任务会重复记录、并且永远无法回到原始实现。
  window.__dyNetRestore = () => {
    try { if (window.fetch !== of) window.fetch = of; } catch {}
    try {
      XMLHttpRequest.prototype.open = xopen;
      XMLHttpRequest.prototype.send = xsend;
    } catch {}
    window.__dyNetHooked = false;
    window.__dyNetRestore = undefined;
  };
  return 'hooked';
})()`;

/** 摘掉网络钩子，把页面的 fetch/XHR 还原成原始实现（没挂过就什么都不做）。 */
export const DY_NET_UNHOOK = `(() => {
  try {
    if (typeof window.__dyNetRestore === 'function') {
      window.__dyNetRestore();
      return 'restored';
    }
    return 'no-hook';
  } catch {
    return 'restore-failed';
  }
})()`;

export const DY_NET_URLS = `(() => {
  return JSON.stringify((window.__dyNetBodies || []).slice(-40).map((x) => (typeof x === 'string' ? '' : x.url)));
})()`;

/** 优先从 URL 里取商品编号：抖店的保存/查询接口会把 product_id 放在 query 上，响应体里往往没有。 */
export const DY_NET_DIAG = `(() => {
  return JSON.stringify({
    hooked: !!window.__dyNetHooked,
    ids: (window.__dyNetIds || []).slice(-5),
    urls: (window.__dyNetBodies || []).slice(-5).map((x) => x.url),
    href: location.href.slice(0, 160),
  });
})()`;

export const DY_NET_IDS = `(() => {
  const ids = window.__dyNetIds || [];
  return JSON.stringify(ids.slice().reverse());
})()`;

export const DY_SAVE_DRAFT = `(() => {
  ${DY_PAGE_KIT};
  const banned = ['发布商品', '提交审核', '立即上架'];
  const btns = window.__dy.buttons();
  const bannedPresent = btns.filter((b) => banned.includes(b.text.replace(/\\s+/g, ''))).map((b) => b.text);
  const save = [...document.querySelectorAll('button')].filter(window.__dy.visible)
    .find((e) => !e.disabled && /^保存草稿$|^存草稿$/.test(window.__dy.clean(e.innerText).replace(/\\s+/g, '')));
  if (!save) return { ok: false, reason: 'no-save-button', bannedPresent, buttons: btns.map((b) => b.text) };
  const label = window.__dy.clean(save.innerText).replace(/\\s+/g, '');
  window.__dy.clickEl(save);
  return { ok: true, label, bannedPresent };
})()`;

/** 点「填写检查」，把缺的必填项读回来。 */
export const DY_RUN_CHECK = `(() => {
  ${DY_PAGE_KIT};
  const b = [...document.querySelectorAll('button')].filter(window.__dy.visible)
    .filter((e) => /填写检查|检查/.test(window.__dy.clean(e.innerText)) && !e.disabled)[0];
  if (!b) return { ok: false, reason: 'no-check-button' };
  window.__dy.clickEl(b);
  return { ok: true };
})()`;

/** 旧页面模式的 asyncCheck 诊断钩子：仅采集站点响应，不能证明当前保存事务可放行。 */
export const DY_ASYNC_CHECK_ARM = `(() => {
  window.__dyCheck = { at: 0, seen: 0, code: null, msg: '', raw: '' };
  if (window.__dyCheckHooked) return 'kept';
  window.__dyCheckHooked = true;
  const note = (url, text) => {
    try {
      if (!/asyncCheck/.test(String(url || ''))) return;
      window.__dyCheck.seen = (window.__dyCheck.seen || 0) + 1;
      window.__dyCheck.at = Date.now();
      let v = null;
      try { v = JSON.parse(text); } catch (e) { v = null; }
      window.__dyCheck.code = v && v.code !== undefined && v.code !== null ? v.code : null;
      window.__dyCheck.msg = (v && (v.msg || v.message)) || '';
      window.__dyCheck.raw = String(text || '').slice(0, 400);
    } catch (e) { /* 钩子不能影响页面 */ }
  };
  const of = window.fetch;
  if (typeof of === 'function' && !window.__dyCheckFetch) {
    window.__dyCheckFetch = true;
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const p = of.apply(this, arguments);
      try {
        p.then((r) => r.clone().text().then((t) => note(url, t)).catch(() => {})).catch(() => {});
      } catch (e) { /* ignore */ }
      return p;
    };
  }
  const proto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (proto && !window.__dyCheckXhr) {
    window.__dyCheckXhr = true;
    const oo = proto.open, os = proto.send;
    proto.open = function (m, u) { try { this.__dyUrl = u; } catch (e) {} return oo.apply(this, arguments); };
    proto.send = function () {
      try {
        this.addEventListener('load', () => { try { note(this.__dyUrl, this.responseText); } catch (e) {} });
      } catch (e) { /* ignore */ }
      return os.apply(this, arguments);
    };
  }
  return 'armed';
})()`;

/** 读取旧页面诊断；code 与面板文案均不得作为当前保存事务的放行凭据。 */
export const DY_ASYNC_CHECK_READ = `(() => {
  const c = window.__dyCheck || {};
  const text = document.body ? document.body.innerText : '';
  const i = text.indexOf('必填项已完成');
  const panel = i >= 0 ? text.slice(i, i + 26).replace(/\\s+/g, ' ').trim() : '';
  const parseFail = text.indexOf('组件数据解析失败') >= 0;
  return { seen: c.seen || 0, code: c.code === undefined ? null : c.code, msg: c.msg || '', at: c.at || 0, panel, parseFail, raw: c.raw || '' };
})()`;

export const DY_GOTO_LIST = `(() => {
  ${DY_PAGE_KIT};
  const link = [...document.querySelectorAll('a,button')].filter(window.__dy.visible)
    .filter((e) => /商品管理|商品列表|返回商家后台/.test(window.__dy.clean(e.innerText)))[0];
  if (link) { window.__dy.clickEl(link); return { ok: true, via: 'click' }; }
  return { ok: false };
})()`;

/** 把一段页面脚本 + 可选参数拼成 evaluate 的 code。 */
export const dyScript = (body: string, arg?: unknown): string =>
  (body.includes('window.__dy') ? body : `(() => { ${DY_PAGE_KIT}; return ${body}; })()`).replace(
    /__DY_ARG__/g,
    arg === undefined ? 'undefined' : JSON.stringify(arg),
  );
