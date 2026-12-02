/**
 * 抖店类目：纯逻辑部分。
 *
 * 为什么单独抽出来：抖店第 1 段的类目是「平台按主图+标题推荐」的胶囊，实测经常推荐不出来，
 * 只剩「手动选择类目」浮层。浮层里的选择必须靠文本精确匹配 + 唯一性判断，
 * 这部分逻辑和浏览器无关，抽出来才能被测试钉住，避免再把「空推荐」误判成「未开通」。
 */

export type DyCategoryPoint = { x: number; y: number };

export type DyCategoryItem = {
  text: string;
  level: number;
  hasChildren: boolean;
  disabled?: boolean;
  point: DyCategoryPoint;
};

/** 全角空格、全角分隔符、多余空白都归一，避免「汽车 ＞ 用品」和「汽车>用品」被当成两件事。 */
export function normalizeCategoryText(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u3000\s]+/g, '')
    .replace(/[>＞»／/]+/g, '>')
    .replace(/^>+/, '')
    .replace(/>+$/, '');
}

/** 把「汽车 > 用品/配件 > 轮胎」这类文本拆成层级数组。 */
export function splitCategoryPath(value: unknown): string[] {
  return normalizeCategoryText(value).split('>').filter(Boolean);
}

/** 取路径最后一段（抖店只认叶子类目名）。 */
export function categoryLeaf(value: unknown): string {
  const parts = splitCategoryPath(value);
  return parts.length ? parts[parts.length - 1] : '';
}

export type DouyinCategoryMapping = {
  sourcePath: string;
  targetPath: string[];
  expectedLeafId?: string;
  plugin?: 'generic' | 'tire';
};

/**
 * 精确选择运营路径对应的店铺映射。
 * 重复规范化路径是配置错误，绝不按第一条或包含关系猜一个。
 */
export function resolveCategoryMapping(
  sourcePath: unknown,
  mappings: DouyinCategoryMapping[] | undefined,
):
  | { ok: true; mapping: DouyinCategoryMapping }
  | { ok: false; reason: 'none' | 'many'; candidates: string[] } {
  const wanted = normalizeCategoryText(sourcePath);
  if (!wanted) return { ok: false, reason: 'none', candidates: [] };
  const hits = (mappings || []).filter(
    (mapping) => normalizeCategoryText(mapping.sourcePath) === wanted,
  );
  if (!hits.length) return { ok: false, reason: 'none', candidates: [] };
  if (hits.length > 1)
    return { ok: false, reason: 'many', candidates: hits.map((item) => item.sourcePath) };
  return { ok: true, mapping: hits[0] };
}

export type DyCategoryPick =
  | { ok: true; item: DyCategoryItem }
  | { ok: false; reason: 'none' | 'many' | 'disabled'; candidates: string[] };

/**
 * 在一层类目列表里挑唯一匹配项。
 * 规则：文本必须整串相等（归一化后），不做包含匹配——包含匹配会挑到「其他/配件」这类同名叶子。
 * 同一层出现两个以上相同文本时返回 many，交给上层停下让人确认，绝不按第一个兜底。
 */
export function pickUniqueCategoryItem(
  items: DyCategoryItem[],
  want: string,
  level?: number,
): DyCategoryPick {
  const target = normalizeCategoryText(want);
  if (!target) return { ok: false, reason: 'none', candidates: [] };
  const sameLevel = items.filter((item) => level === undefined || item.level === level);
  const hits = sameLevel.filter((item) => normalizeCategoryText(item.text) === target);
  if (!hits.length) return { ok: false, reason: 'none', candidates: [] };
  if (hits.length > 1)
    return { ok: false, reason: 'many', candidates: hits.map((item) => item.text) };
  const [hit] = hits;
  if (hit.disabled) return { ok: false, reason: 'disabled', candidates: [hit.text] };
  return { ok: true, item: hit };
}

/** 判断浮层里这一层是不是已经展开到了叶子：给出的最后一段命中且该节点没有子级。 */
export function reachedLeaf(items: DyCategoryItem[], leaf: string): boolean {
  const pick = pickUniqueCategoryItem(items, leaf);
  return pick.ok && !pick.item.hasChildren;
}

/* ---------------------------------------------------------------- 页面侧脚本 */

/** 在页面里做一次原生值写入，让 React 的受控输入接住（focus → setter → input/change/keyup → blur）。 */
const SET_VALUE = `
  const setValue = (el, value) => {
    el.focus();
    const desc = Object.getOwnPropertyDescriptor(el.__proto__, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
    el.blur();
  };
`;

/** 「没有满意的推荐结果？手动选择类目」入口：找可点元素，返回中心点，不做任何点击。 */
export const DY_CATEGORY_ENTRY = `(() => {
  const seen = new Set();
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const hits = [];
  for (const el of document.querySelectorAll('a,button,span,div')) {
    if (!el.getClientRects().length) continue;
    const text = norm(el.innerText);
    // 不同版本的入口文案不一样：有的是「手动选择类目」，有的只有「手动选择」。
    if (!text.includes('手动选择')) continue;
    // 只留最内层：父节点同样包含这段文字说明它不是真入口
    if ([...el.querySelectorAll('*')].some((child) => norm(child.innerText).includes('手动选择'))) continue;
    const clickable = el.closest('a,button,[role=button],span') || el;
    if (seen.has(clickable)) continue;
    seen.add(clickable);
    const r = clickable.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hitEl = document.elementFromPoint(x, y);
    hits.push({
      text: norm(clickable.innerText).slice(0, 40),
      point: { x: Math.round(x), y: Math.round(y) },
      hitsSelf: !!hitEl && (hitEl === clickable || clickable.contains(hitEl)),
    });
  }
  return { found: hits.length, unique: hits.length === 1, hits };
})()`;

/** 手动选择类目浮层是否打开：必须是可见容器，且里面有搜索框或类目列表。 */
export const DY_CATEGORY_POPUP = `(() => {
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const visible = (el) => {
    if (!el.getClientRects().length) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  const roots = [...document.querySelectorAll('[role=dialog],[class*=modal],[class*=Modal],[class*=popup],[class*=Popup],[class*=cascader],[class*=Cascader],[class*=category],[class*=Category]')]
    .filter(visible)
    .filter((el) => {
      const text = norm(el.innerText);
      return text.includes('类目') && (el.querySelector('input') || el.querySelectorAll('[class*=item],[class*=Item],li').length > 1);
    });
  const root = roots.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0] || null;
  if (!root) return { open: false, hasSearch: false, itemCount: 0, title: '' };
  const inputs = [...root.querySelectorAll('input')].filter(visible);
  const items = [...root.querySelectorAll('[class*=item],[class*=Item],li')].filter(visible);
  return {
    open: true,
    hasSearch: inputs.length > 0,
    itemCount: items.length,
    title: norm(root.innerText).slice(0, 40),
  };
})()`;

/** 浮层里当前可见的一层类目，按缩进猜层级，返回中心点。 */
export const DY_CATEGORY_ITEMS = `(() => {
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const roots = [...document.querySelectorAll('[role=dialog],[class*=modal],[class*=Modal],[class*=popup],[class*=Popup],[class*=cascader],[class*=Cascader],[class*=category],[class*=Category]')]
    .filter(visible)
    .filter((el) => norm(el.innerText).includes('类目'));
  const root = roots[0];
  if (!root) return { items: [] };
  const raw = [...root.querySelectorAll('[class*=item],[class*=Item],li')].filter(visible);
  const items = [];
  for (const el of raw) {
    const text = norm(el.innerText);
    if (!text || text.length > 40) continue;
    if ([...el.querySelectorAll('*')].some((child) => norm(child.innerText) === text)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0;
    items.push({
      text,
      level: Math.max(0, Math.round(pad / 16)),
      hasChildren: /arrow|expand|chevron|next/i.test(el.className || '') || !!el.querySelector('[class*=arrow],[class*=Arrow],[class*=chevron]'),
      disabled: el.getAttribute('aria-disabled') === 'true' || /disabled/i.test(el.className || ''),
      point: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
    });
  }
  return { items: items.slice(0, 120) };
})()`;

/** 在浮层搜索框里输入关键词（真实输入事件）。 */
export const DY_CATEGORY_SEARCH = (keyword: string) => `(() => {${SET_VALUE}
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const roots = [...document.querySelectorAll('[role=dialog],[class*=modal],[class*=Modal],[class*=popup],[class*=Popup],[class*=cascader],[class*=Cascader],[class*=category],[class*=Category]')]
    .filter((el) => el.getClientRects().length && norm(el.innerText).includes('类目'));
  const root = roots[0];
  if (!root) return { ok: false, reason: 'no-popup' };
  const input = [...root.querySelectorAll('input')].find((el) => el.getClientRects().length && !el.disabled);
  if (!input) return { ok: false, reason: 'no-input' };
  setValue(input, ${JSON.stringify(keyword)});
  return { ok: true, value: input.value };
})()`;

/**
 * 按“上传区文案”精确定位 file input 并打标记。
 * 抖店发布页同时存在多个隐藏 input（主图/商品图/详情图/规格图弹层），
 * 全页 querySelector 取第一个会张冠李戴；这里从每个 input 向上爬祖先，
 * 找包含目标文案的最近容器，取「容器最小」的那个 input。
 */
export const DY_MARK_UPLOAD = (labels: string[]) => `(() => {
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const wants = ${JSON.stringify(labels.map((l) => l.replace(/[\s\u3000]+/g, '')))};
  const inputs = [...document.querySelectorAll('input[type=file]')];
  const total = inputs.length;
  let best = null;
  inputs.forEach((el) => {
    let node = el.parentElement;
    for (let depth = 0; depth < 8 && node; depth += 1) {
      const text = norm(node.innerText);
      const hit = wants.find((want) => text.includes(want));
      if (hit) {
        const score = text.length;
        if (!best || score < best.score) best = { el, hit, score, depth };
        break;
      }
      node = node.parentElement;
    }
  });
  if (!best) return { ok: false, total };
  best.el.setAttribute('data-dy-upload', 'target');
  const selector = 'input[data-dy-upload="target"]';
  if (document.querySelectorAll(selector).length !== 1) {
    best.el.removeAttribute('data-dy-upload');
    return { ok: false, total, reason: 'not-unique' };
  }
  return { ok: true, selector, label: best.hit, total, depth: best.depth };
})()`;

/** 浮层里的「确定/确认/保存/完成」按钮：有些浮层选完叶子不会自动关闭。 */
export const DY_CATEGORY_CONFIRM = `(() => {
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const visible = (el) => el.getClientRects().length > 0;
  const roots = [...document.querySelectorAll('[role=dialog],[class*=modal],[class*=Modal],[class*=popup],[class*=Popup],[class*=cascader],[class*=Cascader],[class*=category],[class*=Category]')]
    .filter(visible)
    .filter((el) => norm(el.innerText).includes('类目'));
  const root = roots[0];
  if (!root) return { ok: false, reason: 'no-popup' };
  const wanted = ['确定', '确认', '保存', '完成', '确定选择'];
  const btn = [...root.querySelectorAll('button,[role=button],span,div')]
    .filter(visible)
    .filter((el) => wanted.includes(norm(el.innerText)))
    .filter((el) => ![...el.querySelectorAll('*')].some((child) => wanted.includes(norm(child.innerText))))
    .map((el) => {
      const r = (el.closest('button,[role=button]') || el).getBoundingClientRect();
      return { text: norm(el.innerText), point: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } };
    })
    .filter((item) => item.point.x > 0 && item.point.y > 0)[0];
  if (!btn) return { ok: false, reason: 'no-confirm', buttons: [...root.querySelectorAll('button')].filter(visible).map((b) => norm(b.innerText)).slice(0, 8) };
  return { ok: true, ...btn };
})()`;

/** 主表单侧回读：类目区文本 + 「下一步」是否可用。 */
export const DY_CATEGORY_STATE = `(() => {
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const text = norm(document.body.innerText);
  const star = text.indexOf('商品类目');
  const around = star >= 0 ? text.slice(star, star + 120) : '';
  const next = [...document.querySelectorAll('button')]
    .filter((b) => b.getClientRects().length && norm(b.innerText) === '下一步')
    .map((b) => ({
      enabled: !b.disabled && b.getAttribute('aria-disabled') !== 'true',
      point: (() => {
        const r = b.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })(),
    }));
  return { around, next: next[0] || null, popupLeftOver: text.includes('手动选择类目') };
})()`;

/**
 * 抖店按主图/标题猜的类目经常猜歪（实测轮胎被推成「自行车外胎」），
 * 这时只能按标题关键词给出一个明确路径，交给「手动选择类目」去点。
 * 只放能确定到叶子的词，其余返回 null（宁可停下来让人选，也不猜）。
 */
const CATEGORY_GUESS: Array<{ test: RegExp; path: string }> = [
  { test: /轮胎|胎面|防爆胎/i, path: '整车及配件 > 汽车零配件 > 轮胎 > 乘用车轮胎' },
  { test: /轮毂|轮辋/i, path: '整车及配件 > 汽车零配件 > 轮毂 > 铝合金轮毂' },
];

export function guessCategoryPath(title: string, extra: string[] = []): string | null {
  const text = [title, ...extra].filter(Boolean).join(' ');
  const hit = CATEGORY_GUESS.find((item) => item.test.test(text));
  return hit ? hit.path : null;
}

/**
 * 上传候选：把每个 file input 连同「最近的容器文案 / 矩形 / 容器里已有图片数」一起返回。
 * 抖店的发布页在进入第 2 段后会有 20 多个隐藏 input，靠文案必中不了；
 * 调用方按「文案命中 → 空槽位 → 视口内」排序逐个试，并用图片数增加作为成功证据。
 */
export const DY_UPLOAD_CANDIDATES = (labels: string[]) => `(() => {
  const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
  const wants = ${JSON.stringify(labels.map((l) => l.replace(/[\s\u3000]+/g, '')))};
  const inputs = [...document.querySelectorAll('input[type=file]')];
  const slots = inputs.map((el, idx) => {
    let node = el.parentElement;
    let text = '';
    let images = 0;
    let rect = null;
    for (let depth = 0; depth < 6 && node; depth += 1) {
      const inner = norm(node.innerText);
      if (inner && !text) text = inner.slice(0, 40);
      const imgs = node.querySelectorAll('img').length;
      if (imgs > images) images = imgs;
      const r = node.getBoundingClientRect();
      if (!rect && r.width > 40 && r.height > 40) rect = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      node = node.parentElement;
    }
    const matched = wants.find((want) => text.includes(want)) || '';
    return { idx, text, matched, images, rect, inView: rect ? rect.y >= -20 && rect.y <= innerHeight : false };
  });
  slots.sort((a, b) => {
    const rank = (s) => (s.matched ? 0 : s.inView ? 1 : 2) * 10 + (s.images === 0 ? 0 : 1);
    return rank(a) - rank(b);
  });
  return { total: inputs.length, slots: slots.slice(0, 8) };
})()`;

/** 给第 idx 个 file input 打标记，返回唯一选择器。 */
export const DY_MARK_UPLOAD_INDEX = (idx: number) => `(() => {
  const inputs = [...document.querySelectorAll('input[type=file]')];
  const el = inputs[${idx}];
  if (!el) return { ok: false };
  el.setAttribute('data-dy-upload', 'target');
  const selector = 'input[data-dy-upload="target"]';
  const unique = document.querySelectorAll(selector).length === 1;
  if (!unique) el.removeAttribute('data-dy-upload');
  return { ok: unique, selector };
})()`;

/** 该槽位容器里现有图片数（上传成功的证据）。 */
export const DY_SLOT_IMAGES = (idx: number) => `(() => {
  const inputs = [...document.querySelectorAll('input[type=file]')];
  const el = inputs[${idx}];
  if (!el) return -1;
  let node = el.parentElement;
  let best = 0;
  for (let depth = 0; depth < 6 && node; depth += 1) {
    best = Math.max(best, node.querySelectorAll('img').length);
    node = node.parentElement;
  }
  return best;
})()`;

/** 槽位状态：图片数、是否已有 CDN 图（真上传成功的证据）、是否出现「编辑/删除」控件。 */
export const DY_SLOT_STATE = (idx: number) => `(() => {
  const inputs = [...document.querySelectorAll('input[type=file]')];
  const el = inputs[${idx}];
  if (!el) return { ok: false };
  const norm = (v) => String(v || '').replace(/\\s+/g, '');
  let node = el.parentElement;
  let text = '';
  let imgs = 0;
  let cdn = 0;
  for (let depth = 0; depth < 6 && node; depth += 1) {
    const inner = norm(node.innerText);
    if (inner && !text) text = inner.slice(0, 60);
    for (const img of node.querySelectorAll('img')) {
      imgs += 1;
      const src = String(img.currentSrc || img.src || '');
      if (/ecombdimg|pddpic|ecom-qualification|byteimg|snssdk/i.test(src)) cdn += 1;
    }
    node = node.parentElement;
  }
  return { ok: true, imgs, cdn, controls: /编辑|删除/.test(text), text };
})()`;

/**
 * 抖店类目浮层实际结构（真机 dump）：`selectTree` 里是 `catItem`，叶子被选中时
 * 带 `style_selected`；底部是 `ecom-g-btn-primary` 的「确认」。没有搜索框、
 * 也不是可展开的级联，只有「最近创建」一条推荐 + 一级大类。
 * 所以这里先看有没有已经选中的目标叶子，没有才按层级点。
 */
export const DY_CATEGORY_AUTOPICK = (segments: string[]) => `(async () => {
  const norm = (v) => String(v == null ? '' : v).replace(/[\\s\\u3000]+/g, '');
  const visible = (el) => el.getClientRects().length > 0;
  const want = ${JSON.stringify(segments.map((s) => String(s || '').trim()))}.map(norm).filter(Boolean);
  const leaf = want[want.length - 1];
  const log = [];
  const selectedLeaf = () => [...document.querySelectorAll('[class*=selected]')]
    .filter(visible).map((el) => norm(el.innerText)).find((t) => t === leaf);
  const items = () => [...document.querySelectorAll('[class*=catItem],[class*=catItem] *')]
    .filter((el) => visible(el) && el.children.length === 0 && norm(el.innerText));
  const clickByText = (text) => {
    const hit = items().find((el) => norm(el.innerText) === text)
      || items().find((el) => norm(el.innerText).includes(text));
    if (!hit) return false;
    (hit.closest('[class*=catItem]') || hit).click();
    return true;
  };
  // 浮层刚打开时是 spinner，catItem 还没渲染，直接找必然 not-found。
  for (let wait = 0; wait < 15; wait += 1) {
    if (items().length) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  log.push('catItems=' + items().length);
  log.push('preselected=' + (selectedLeaf() || 'none'));
  for (let round = 0; round < Math.max(want.length, 2) && !selectedLeaf(); round += 1) {
    const text = want[Math.min(round, want.length - 1)];
    const ok = clickByText(text);
    log.push('round' + round + '=' + text + ':' + (ok ? 'clicked' : 'not-found'));
    if (!ok) break;
    await new Promise((r) => setTimeout(r, 800));
  }
  const confirmed = selectedLeaf();
  if (!confirmed) return { ok: false, reason: 'leaf-not-selected', log, text: [...document.querySelectorAll('[class*=selectTree]')].map((el) => norm(el.innerText).slice(0, 120))[0] || '' };
  const btn = [...document.querySelectorAll('button,span,div')]
    .filter(visible)
    .filter((el) => ['确认', '确定'].includes(norm(el.innerText)))
    .filter((el) => ![...el.querySelectorAll('*')].some((ch) => ['确认', '确定'].includes(norm(ch.innerText))))
    .sort((a, b) => b.getBoundingClientRect().y - a.getBoundingClientRect().y)[0];
  if (!btn) return { ok: false, reason: 'no-confirm', log };
  const box = (btn.closest('button') || btn).getBoundingClientRect();
  const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  (btn.closest('button') || btn).click();
  log.push('confirm-clicked');
  return { ok: true, log, leaf: confirmed, point };
})()`;
