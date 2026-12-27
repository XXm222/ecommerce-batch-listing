/**
 * 淘宝/天猫「发布商品 → 保存草稿」流程。
 *
 * 全部步骤都在真实后台验证过（见 项目文档/25淘宝发品流程Workflow.md 与
 * verification/taobao-20261006/）。三条硬规则，改动前务必先读：
 *
 *  1. 控件定位必须过滤「可见且有尺寸」。页面保留同一套控件的多份实例，
 *     其中一份未布局（0×0），querySelector 命中的往往是隐藏副本 —— 往它填值
 *     页面上「看着生效」但 React 状态没变，按钮永远不可用。统一用 markVisible()。
 *  2. 文本输入必须走真实键盘事件。扩展的 fill（改 DOM value）不会更新受控组件，
 *     所以一律用 bridge.fill(selector, value, 'keyboard')。
 *  3. 残留的 .next-overlay-backdrop 是透明遮罩，会吃掉所有 CDP 真实鼠标点击；
 *     真实点击前先 closeOverlays()。
 */
import fs from 'node:fs';
import path from 'node:path';
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError, type ExecutionContext } from '../execution';
import type { Product, Shop, Task, TaskStep } from '../../src/types';
import {
  type CategoryAttributeAgent,
  type CategoryRecipe,
  computeSchemaHash,
  schemaFieldsFromTaobao,
} from '../category-attribute-agent';

// ─────────────────────────── 常量 ───────────────────────────

export const TAOBAO_C_PUBLISH_AI_ENTRY = 'https://item.upload.taobao.com/sell/ai/category.htm';
export const TAOBAO_C_PUBLISH_V2_ENTRY = 'https://item.upload.taobao.com/sell/v2/category.htm';
export const TMALL_PUBLISH_ENTRY = 'https://sell.publish.tmall.com/tmall/ai/category.htm';
export const TAOBAO_PUBLISH_ENTRY = TAOBAO_C_PUBLISH_AI_ENTRY;
export const TAOBAO_C_ITEM_EDIT = 'https://item.upload.taobao.com/sell/v2/publish.htm';
export const TAOBAO_ITEM_EDIT = 'https://sell.publish.tmall.com/tmall/itemEdit.htm';
export const TAOBAO_DRAFT_LIST =
  'https://myseller.taobao.com/home.htm/SellManage/in_stock?current=1&pageSize=20';

export const TAOBAO_PUBLISH_HOSTS = new Set([
  'item.upload.taobao.com',
  'item.publish.taobao.com',
  'upload.taobao.com',
  'sell.publish.tmall.com',
]);

export type TaobaoPublishChannel = 'taobao' | 'tmall';

export function normalizeTaobaoPublishUrl(raw?: string | null): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  const withProto = value.startsWith('//') ? `https:${value}` : value;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (!TAOBAO_PUBLISH_HOSTS.has(parsed.hostname.toLowerCase())) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * 按店铺渠道生成发品页候选入口：
 * - 若千牛工作台已探测到真实的「发布宝贝」链接，最优先使用；
 * - 天猫店优先走 sell.publish.tmall.com，淘宝 C 店（及未知渠道）优先走 item.upload.taobao.com，
 *   并在遇到跨平台错误页时自动回落到另一渠道。
 */
export function buildTaobaoPublishEntries(detected?: {
  publishUrl?: string | null;
  channel?: TaobaoPublishChannel | null;
}): string[] {
  const entries: string[] = [];
  const push = (url?: string | null) => {
    const norm = normalizeTaobaoPublishUrl(url);
    if (norm && !entries.includes(norm)) entries.push(norm);
  };
  const detectedUrl = normalizeTaobaoPublishUrl(detected?.publishUrl);
  if (detectedUrl) push(detectedUrl);

  let channel: TaobaoPublishChannel = detected?.channel === 'tmall' ? 'tmall' : 'taobao';
  if (!detected?.channel && detectedUrl) {
    channel =
      new URL(detectedUrl).hostname.toLowerCase() === 'sell.publish.tmall.com' ? 'tmall' : 'taobao';
  }

  const ordered =
    channel === 'tmall'
      ? [TMALL_PUBLISH_ENTRY, TAOBAO_C_PUBLISH_AI_ENTRY, TAOBAO_C_PUBLISH_V2_ENTRY]
      : [TAOBAO_C_PUBLISH_AI_ENTRY, TAOBAO_C_PUBLISH_V2_ENTRY, TMALL_PUBLISH_ENTRY];
  for (const url of ordered) push(url);
  return entries;
}

/** 1:1 主图上限。超出部分会被系统分装到别的槽位，必须先裁到 5 张。 */
export const TAOBAO_MAIN_IMAGE_LIMIT = 5;
/** 宝贝详情图上限。 */
export const TAOBAO_DETAIL_IMAGE_LIMIT = 20;
/** 标题长度上限，汉字按 2 字符计。 */
export const TAOBAO_TITLE_LIMIT = 60;

/**
 * 发货地兜底值。只在商品资料没填时使用 —— 天猫必填且必须级联到市，
 * 正确来源是商品资料（淘宝模板 v4）的「发货地省份 / 发货地城市」。
 */
export const TAOBAO_DEFAULT_ORIGIN = { province: '广东', city: '深圳' };

/** 上架时间三个单选的顺序，与后台一致。 */
export const TAOBAO_SHELF_TIME_INDEX: Record<string, number> = {
  立刻上架: 0,
  定时上架: 1,
  放入仓库: 2,
};
/** 发货时间单选的顺序，与后台一致。 */
export const TAOBAO_DELIVERY_TIME_INDEX: Record<string, number> = {
  今日发: 0,
  '48小时': 1,
  大于48小时: 2,
};

/** 淘宝发品设置：优先取商品资料，缺失时退回后台默认值。 */
export function taobaoListingSettings(product: Pick<Product, 'taobao'>) {
  const t = product.taobao;
  const pick = (value: string | undefined, fallback: string) => (value || '').trim() || fallback;
  return {
    originProvince: pick(t?.originProvince, TAOBAO_DEFAULT_ORIGIN.province),
    originCity: pick(t?.originCity, TAOBAO_DEFAULT_ORIGIN.city),
    extractWay: pick(t?.extractWay, '邮寄'),
    freightBearer: pick(t?.freightBearer, '卖家承担'),
    deliveryTime: pick(t?.deliveryTime, '48小时'),
    shelfTime: pick(t?.shelfTime, '放入仓库'),
    auctionPoint: pick(t?.auctionPoint, '0.5'),
    /** 商品资料里是否真的填了发货地；没填时读回要给运营提示。 */
    originFromProduct: Boolean((t?.originProvince || '').trim() && (t?.originCity || '').trim()),
  };
}

/** 可见性判定片段，注入到每个页面脚本里。 */
export const TB_SHOWN =
  "const shown=e=>{if(!e)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&getComputedStyle(e).visibility!=='hidden';};";

/** 主图/详情图的槽位与期望数量，用于提交前的图片落位核对。 */
export const TAOBAO_IMAGE_SLOTS = [
  { id: 'mainImagesGroup', label: '1:1主图', expect: 'uploaded-main' },
  { id: 'descRepublicOfSell', label: '宝贝详情', expect: 'uploaded-detail' },
  { id: 'threeToFourImages', label: '3:4主图', expect: 0 },
  { id: 'diaopai', label: '吊牌图', expect: 0 },
  { id: 'yinHeWhiteBgImage', label: '白底图', expect: 0 },
  { id: 'uspImageV3', label: '卖点图', expect: 0 },
  { id: 'guideImageGroup', label: '导购素材·透明素材图', expect: 'platform-png' },
] as const;

// ─────────────────────── 纯函数（可单测） ───────────────────────

/** 天猫按汉字 2 字符、其余 1 字符计标题长度。 */
export function taobaoCharLength(text: string): number {
  let total = 0;
  for (const char of text) total += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char) ? 2 : 1;
  return total;
}

/** 标题不合规时返回原因，合规返回 null。 */
export function taobaoTitleProblem(title: string): string | null {
  const text = (title || '').trim();
  if (!text) return '商品标题为空';
  const length = taobaoCharLength(text);
  if (length > TAOBAO_TITLE_LIMIT)
    return `商品标题超长：${length}/${TAOBAO_TITLE_LIMIT}（汉字按 2 字符计）`;
  return null;
}

/**
 * 图片落位计划。
 * 主图位上限 5，所以轮播图必须裁到 5 张；详情图取全部并受 20 张上限约束。
 * 超限不静默截断，交由调用方决定是报错还是裁剪。
 */
export function taobaoImagePlan(product: Pick<Product, 'main' | 'detail'>): {
  main: string[];
  detail: string[];
  overflow: { main: number; detail: number };
} {
  const main = (product.main || []).slice(0, TAOBAO_MAIN_IMAGE_LIMIT);
  const detail = (product.detail || []).slice(0, TAOBAO_DETAIL_IMAGE_LIMIT);
  return {
    main,
    detail,
    overflow: {
      main: Math.max(0, (product.main || []).length - TAOBAO_MAIN_IMAGE_LIMIT),
      detail: Math.max(0, (product.detail || []).length - TAOBAO_DETAIL_IMAGE_LIMIT),
    },
  };
}

/** 一口价：天猫只有一个价格，取第一个有库存 SKU 的「单买价」。 */
export function taobaoPrice(product: Pick<Product, 'skus'>): string | null {
  const skus = product.skus || [];
  const inStock = skus.filter((sku) => Number(sku.stock) > 0);
  const pool = inStock.length ? inStock : skus;
  for (const sku of pool) {
    const value = String(sku.single || '').trim();
    if (/^\d+(\.\d{1,2})?$/.test(value)) return value;
  }
  return null;
}

/** 商品数量：单规格手填总库存；多规格由表格自动汇总，这里给出期望值用于回读校验。 */
export function taobaoQuantity(product: Pick<Product, 'skus'>): number {
  return (product.skus || []).reduce((sum, sku) => sum + (Number(sku.stock) || 0), 0);
}

export type TaobaoAttributePlan = {
  /** 商品资料里的属性名，如「材质」。 */
  name: string;
  /** 要写入的值。 */
  value: string;
  /** 后台选项写法略有差异时的候选别名（如 205mm / 205、16英寸 / 16）。 */
  aliases?: string[];
};

export type ParsedTireSpec = {
  /** 标准规格串，如 205/55R16 */
  spec: string;
  width: string;
  aspectRatio: string;
  rim: string;
  loadIndex?: string;
  speedRating?: string;
};

/** 从标题或 SKU 规格串中解析标准乘用车轮胎规格（如 205/55R16 91V、215/60ZR17 96H）。 */
export function parseTaobaoTireSpec(text: string): ParsedTireSpec | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const match = raw.match(
    /(\d{3})\s*\/\s*(\d{2})\s*[Zz]?[Rr]\s*(\d{2})(?:\s*(\d{2,3})\s*([A-Za-z]))?/,
  );
  if (!match) return null;
  const [, width, aspectRatio, rim, loadIndex, speedRating] = match;
  return {
    spec: `${width}/${aspectRatio}R${rim}`,
    width,
    aspectRatio,
    rim,
    ...(loadIndex ? { loadIndex } : {}),
    ...(speedRating ? { speedRating: speedRating.toUpperCase() } : {}),
  };
}

/**
 * 从商品资料整理出待填写的类目属性。
 * 只取「有值」的属性；能否真正填进去取决于后台该类目的选项，
 * 由 selectOption() 在真实页面上判断（选项没有就跳过并记录）。
 * 轮胎类目下若未手动填齐参数，自动从 SKU 规格或标题拆解胎面宽/扁平比/轮辋直径/负荷/速度级别。
 */
export function taobaoAttributePlan(
  product: Pick<Product, 'material' | 'audience' | 'foldable' | 'attributes'> &
    Partial<Pick<Product, 'category' | 'title' | 'skus'>>,
): TaobaoAttributePlan[] {
  const plan: TaobaoAttributePlan[] = [];
  const push = (name: string, value: unknown, aliases?: string[]) => {
    const text = String(value ?? '').trim();
    if (text && !plan.some((item) => item.name === name)) {
      plan.push(aliases?.length ? { name, value: text, aliases } : { name, value: text });
    }
  };
  push('材质', product.material);
  push('适用人群', product.audience);
  push('折叠功能', product.foldable);
  for (const attribute of product.attributes || []) push(attribute.name, attribute.value);

  if (/轮胎|汽车胎/i.test(product.category || '')) {
    const source = [...(product.skus || []).map((s) => s.spec || ''), product.title || ''].find(
      (candidate) => parseTaobaoTireSpec(candidate),
    );
    const tire = source ? parseTaobaoTireSpec(source) : null;
    if (tire) {
      const fullSpec =
        tire.loadIndex && tire.speedRating
          ? `${tire.spec} ${tire.loadIndex}${tire.speedRating}`
          : '';
      push('轮胎规格', tire.spec, fullSpec ? [fullSpec] : undefined);
      push('胎面宽度', `${tire.width}mm`, [tire.width]);
      push('扁平比', `${tire.aspectRatio}%`, [tire.aspectRatio]);
      push('轮辋直径', `${tire.rim}英寸`, [`${tire.rim}寸`, tire.rim]);
      if (tire.loadIndex) push('负荷指数', tire.loadIndex);
      if (tire.speedRating) push('速度级别', tire.speedRating);
    }
  }
  return plan;
}

/**
 * 把商品资料的类目路径对到天猫 AI 给出的候选项上。
 * 商品资料用 `>` 分隔（拼多多口径），页面用 `>>`，只比对最后一级。
 * 轮胎类目额外兼容「乘用车轮胎 ↔ 汽车轮胎」等价叶子类目，并排除自行车/电动车/摩托车胎。
 * 返回候选项下标，找不到返回 -1 —— 找不到时必须停下来让运营确认，不能猜。
 */
export function matchTaobaoCategoryPath(candidates: string[], category: string): number {
  const leaf = (category || '')
    .split(/\s*>\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  if (!leaf) return -1;
  const normalized = (value: string) => value.replace(/\s+/g, '');
  const exact = candidates.findIndex((text) => normalized(text).includes(normalized(leaf)));
  if (exact >= 0) return exact;
  if (/轮胎/.test(leaf) && !/自行车|电动车|摩托车|平衡车|童车/.test(leaf)) {
    return candidates.findIndex((text) => {
      const norm = normalized(text);
      return (
        /(?:汽车轮胎|乘用车轮胎|轿车轮胎|>>轮胎$)/.test(norm) &&
        !/自行车|电动车|摩托车|平衡车|童车/.test(norm)
      );
    });
  }
  return -1;
}

export type TaobaoSkuRow = { values: string[]; price: string; quantity: string; code?: string };
export type TaobaoSkuDimension = { name: string; values: string[] };
export type TaobaoSkuPlan =
  | { kind: 'single' }
  | { kind: 'dimensions'; dimensions: TaobaoSkuDimension[]; rows: TaobaoSkuRow[] }
  | { kind: 'unsupported'; reason: string };

/**
 * 规格计划。
 *
 * 天猫的建规格抽屉（自定义填写规格）只按「值」建规格，不能命名维度；标准属性模式
 * 又依赖该类目是否下发该销售属性。因此本版只实现**单维度多值**（如容量 10L/20L），
 * 这正是泡脚桶一类商品的常规卖法。
 *
 * 多维度必须显式报错而不是硬塞 —— 旧实现会把 2 个 SKU 压成「一个价 + 总库存」，
 * 商品数据静默出错且上报 passed，这是审计里最严重的一条 P0。
 */
export function taobaoSkuPlan(product: Pick<Product, 'skus'>): TaobaoSkuPlan {
  const skus = product.skus || [];
  const names: string[] = [];
  for (const sku of skus)
    for (const option of sku.options || []) {
      const name = (option.name || '').trim();
      if (name && !names.includes(name)) names.push(name);
    }
  if (!names.length) {
    if (skus.length > 1)
      return {
        kind: 'unsupported',
        reason: `商品有 ${skus.length} 条 SKU 但没有填写「区分方式」，无法建规格；请在规格清单补上规格名称与值`,
      };
    return { kind: 'single' };
  }
  if (names.length > 2)
    return {
      kind: 'unsupported',
      reason: `天猫最多支持两个销售属性，本商品有 ${names.length} 个：${names.join('、')}`,
    };

  // 每个维度的取值按出现顺序去重
  const dimensions: TaobaoSkuDimension[] = names.map((name) => ({ name, values: [] }));
  const rows: TaobaoSkuRow[] = [];
  for (const sku of skus) {
    const values = dimensions.map((dimension) => {
      const hit = (sku.options || []).find(
        (option) => (option.name || '').trim() === dimension.name,
      );
      return (hit?.value || '').trim();
    });
    if (values.some((value) => !value)) continue;
    values.forEach((value, i) => {
      if (!dimensions[i].values.includes(value)) dimensions[i].values.push(value);
    });
    const skuCode = (sku.code || '').trim();
    rows.push({
      values,
      price: (sku.single || '').trim(),
      quantity: (sku.stock || '').trim(),
      ...(skuCode ? { code: skuCode } : {}),
    });
  }
  if (!dimensions.every((dimension) => dimension.values.length)) return { kind: 'single' };
  // 交叉组合必须齐全，否则后台生成的规格表与商品资料对不上
  const expected = dimensions.reduce((count, dimension) => count * dimension.values.length, 1);
  if (rows.length !== expected)
    return {
      kind: 'unsupported',
      reason: `规格组合不完整：${dimensions
        .map((d) => `${d.name}(${d.values.length})`)
        .join(' × ')} 共需 ${expected} 条，实际 ${rows.length} 条；请在规格清单补全全部组合`,
    };
  // 顺序必须与后台生成的表格一致：维度1外层、维度2内层（实跑确认，
  // 见 verification/taobao-20261006/publish-flow/多维度实跑记录.md）。
  // 后台按「维度顺序 + 取值顺序」做笛卡尔积逐行展开，而 Excel 里 SKU 的书写顺序可以任意，
  // 不重排就会把价格/库存填到错误的规格行上。
  const rank = (row: TaobaoSkuRow) =>
    row.values.reduce(
      (acc, value, i) => acc * dimensions[i].values.length + dimensions[i].values.indexOf(value),
      0,
    );
  rows.sort((a, b) => rank(a) - rank(b));
  return { kind: 'dimensions', dimensions, rows };
}

/**
 * 图片落位核对：只对**我们能控制**的两个槽位下硬结论。
 *
 * 3:4主图 / 吊牌图 / 白底图 / 卖点图 / 导购素材都是平台可选位，平台自己会往里放图
 * —— 已实测「导购素材·透明素材图」会被自动生成一张抠好的 PNG。
 * 拿「这些槽位必须为空」去卡，会把平台的正常行为误判成串位并中断提交。
 */
export function taobaoImageProblems(
  slots: Record<string, { count: number; firstSrc?: string | null }>,
): string[] {
  const problems: string[] = [];
  const main = slots.mainImagesGroup;
  if (!main || main.count === 0) problems.push('1:1主图没有图片');
  else if (main.count > TAOBAO_MAIN_IMAGE_LIMIT)
    problems.push(`1:1主图 ${main.count} 张，超过 ${TAOBAO_MAIN_IMAGE_LIMIT} 张上限`);
  const detail = slots.descRepublicOfSell;
  if (!detail || detail.count === 0) problems.push('宝贝详情没有图片');
  return problems;
}

/**
 * 各图片位的实际数量，写进检查项说明供运营核对；不作为失败条件。
 *
 * `unfilled` 说明「商品资料里有、但本流程没有自动上传」的图片位及资料张数：
 * 这几个位（3:4主图 / 白底图 / 卖点图）的上传控件在**跨域 iframe** 的图片空间里，
 * 当前运行时无法操作，因此必须把差异显式写出来，避免运营看到「0 张」误以为已核对过。
 */
export function taobaoImageSummary(
  slots: Record<string, { count: number; firstSrc?: string | null }>,
  unfilled: Record<string, number> = {},
): string {
  const base = TAOBAO_IMAGE_SLOTS.map(
    (slot) => `${slot.label} ${slots[slot.id]?.count ?? 0} 张`,
  ).join('；');
  const notes = Object.entries(unfilled)
    .filter(([id, count]) => count > 0 && (slots[id]?.count ?? 0) === 0)
    .map(([id, count]) => {
      const label = TAOBAO_IMAGE_SLOTS.find((slot) => slot.id === id)?.label ?? id;
      return `${label}资料有 ${count} 张但未自动上传（上传控件在跨域 iframe 内，需人工补）`;
    });
  return notes.length ? `${base}；${notes.join('；')}` : base;
}

// ─────────────────────── 页面脚本 ───────────────────────

const script = (body: string) => `(() => {${TB_SHOWN}${body}})()`;

/** 读取当前千牛工作台上的真实发品链接与店铺渠道（淘宝 C 店 vs 天猫）。 */
export const TB_DETECT_WORKBENCH_PUBLISH = script(
  `const links=[...document.querySelectorAll('a[href]')].map(a=>a.href||'').filter(h=>/(?:item\\.upload\\.taobao\\.com|item\\.publish\\.taobao\\.com|upload\\.taobao\\.com|sell\\.publish\\.tmall\\.com)\\/(?:sell|tmall)\\//i.test(h));` +
    `const publishUrl=links.find(h=>/category|publish|ai/i.test(h))||links[0]||'';` +
    `const body=(document.body?.innerText||'').slice(0,4000);` +
    `const isTmall=(publishUrl&&/sell\\.publish\\.tmall\\.com/i.test(publishUrl))||/天猫商家工作台|天猫商家中心/.test(body);` +
    `const isTaobao=(publishUrl&&/taobao\\.com/i.test(publishUrl))||/淘宝卖家中心|千牛卖家工作台/.test(body);` +
    `return {publishUrl,channel:isTmall?'tmall':(isTaobao?'taobao':null)};`,
);

export type TaobaoFileInputCandidate = {
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  id?: string;
  name?: string;
  className?: string;
  closestId?: string;
  visible?: boolean;
  isCarrier?: boolean;
};

/**
 * 从页面所有 `input[type=file]` 中选出最可能是「以图发品 / 主图上传」的控件下标。
 * 不再写死精确 `accept="image/jpg, image/bmp, image/png, image/jpeg"` 字符串，
 * 兼容新版天猫/淘宝改成 `image/*`、增删格式或调整空格顺序的情况。
 */
export function pickTaobaoImageUploadInput(candidates: TaobaoFileInputCandidate[]): number {
  let bestIndex = -1;
  let bestScore = -1;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (!c || c.disabled || c.isCarrier) continue;
    const accept = String(c.accept || '')
      .trim()
      .toLowerCase();
    const closestId = String(c.closestId || '').toLowerCase();
    // 排除仅视频上传、以及吊牌/资质确认等非主图位隐藏 input
    if (accept.includes('video/') && !accept.includes('image/')) continue;
    if (/diaopai|cert|license|qualif|video/i.test(`${closestId} ${c.name || ''} ${c.id || ''}`))
      continue;

    let score = 0;
    if (accept === 'image/jpg, image/bmp, image/png, image/jpeg') score += 100;
    else if (accept.includes('image/')) score += 70;
    else if (!accept) score += 20;
    else continue; // 明确限定为非图片类型（如 .xlsx/.pdf/.csv）

    if (c.multiple) score += 25;
    if (c.visible) score += 15;
    if (/upload|image|pic|photo|ai/i.test(`${c.className || ''} ${c.name || ''} ${c.id || ''}`))
      score += 5;

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/** 合并主图与详情图供「以图发品」一次上传，去除重复的同一本地图片文件。 */
export function dedupeTaobaoUploadFiles(mainFiles: string[], detailFiles: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const file of [...mainFiles, ...detailFiles]) {
    const key = String(file || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** 检查当前发品入口页状态：是否就绪，或命中跨平台权限错误页。 */
export const TB_PUBLISH_ENTRY_STATE = script(
  `const body=(document.body?.innerText||'').replace(/\\s+/g,' ').trim();` +
    `const errMatch=body.match(/(?:商品发布错误|商品类目未授权|非天猫商家|不是天猫商家|仅限天猫商家|没有发布权限|无权访问此页面|暂无权限发布)[^。\\n]{0,60}/);` +
    `const collectFiles=(root,out)=>{if(!root)return;for(const el of root.querySelectorAll('input[type=file]'))out.push(el);for(const host of root.querySelectorAll('*')){if(host.shadowRoot)collectFiles(host.shadowRoot,out);}};` +
    `const tabs=[...document.querySelectorAll('.item-tab')].filter(shown).map(e=>({text:(e.innerText||'').trim(),active:/active|selected|current/i.test(String(e.className||''))||e.getAttribute('aria-selected')==='true'}));` +
    `const aiTab=tabs.some(t=>t.text==='以图发品');` +
    `const aiTabActive=tabs.some(t=>t.text==='以图发品'&&t.active);` +
    `const allFiles=[];collectFiles(document,allFiles);` +
    `const fileInputs=allFiles.filter(e=>!e.disabled&&!e.hasAttribute('data-tb-upload-carrier'));` +
    `const imageInputReady=fileInputs.some(e=>{const a=String(e.getAttribute('accept')||'').toLowerCase();return a.includes('image/')||(!a&&e.multiple);});` +
    `return {url:location.href,host:location.hostname,error:errMatch?errMatch[0]:'',aiTab,aiTabActive,uploadReady:imageInputReady,imageInputReady};`,
);

/** 扫描并标记页面上最匹配「以图发品」的图片上传 input（支持穿透 open Shadow DOM），找不到时返回完整诊断清单。 */
export const TB_LOCATE_IMAGE_UPLOAD_INPUT = script(
  `const inputs=[];` +
    `const walk=(root,inShadow)=>{if(!root)return;for(const el of root.querySelectorAll('input[type=file]'))inputs.push({el,inShadow});for(const host of root.querySelectorAll('*')){if(host.shadowRoot)walk(host.shadowRoot,true);}};` +
    `walk(document,false);` +
    `for(const {el} of inputs)el.removeAttribute('data-tb-ai-upload');` +
    `const items=inputs.map(({el:e,inShadow},index)=>{` +
    `const closest=e.closest('[id^="sell-field-"],[id]');` +
    `const accept=String(e.getAttribute('accept')||'');` +
    `const parentVisible=e.parentElement?shown(e.parentElement):false;` +
    `return {index,accept,multiple:!!e.multiple,disabled:!!e.disabled,id:e.id||'',name:e.name||'',className:String(e.className||''),closestId:closest?closest.id:'',visible:shown(e)||parentVisible,isCarrier:e.hasAttribute('data-tb-upload-carrier'),inShadow};` +
    `});` +
    `let bestIndex=-1,bestScore=-1;` +
    `for(const c of items){` +
    `if(c.disabled||c.isCarrier)continue;` +
    `const a=c.accept.trim().toLowerCase();` +
    `if(a.includes('video/')&&!a.includes('image/'))continue;` +
    `if(/diaopai|cert|license|qualif|video/i.test(c.closestId+' '+c.name+' '+c.id))continue;` +
    `let score=0;` +
    `if(a==='image/jpg, image/bmp, image/png, image/jpeg')score+=100;` +
    `else if(a.includes('image/'))score+=70;` +
    `else if(!a)score+=20;` +
    `else continue;` +
    `if(c.multiple)score+=25;` +
    `if(c.visible)score+=15;` +
    `if(/upload|image|pic|photo|ai/i.test(c.className+' '+c.name+' '+c.id))score+=5;` +
    `if(score>bestScore){bestScore=score;bestIndex=c.index;}` +
    `}` +
    `let selector='';` +
    `if(bestIndex>=0&&inputs[bestIndex]){inputs[bestIndex].el.setAttribute('data-tb-ai-upload','1');selector='input[data-tb-ai-upload="1"]';}` +
    `const tabs=[...document.querySelectorAll('.item-tab')].filter(shown).map(e=>(e.innerText||'').trim());` +
    `return {selector,url:location.href,tabs,inputs:items.map(({index,accept,multiple,disabled,id,name,closestId,visible,inShadow})=>({index,accept,multiple,disabled,id,name,closestId,visible,inShadow}))};`,
);

/** 「确认，下一步」是否可用。 */
export const TB_NEXT_READY = script(
  `const b=[...document.querySelectorAll('button')].filter(e=>shown(e)&&(e.innerText||'').trim()==='确认，下一步');return b.length===1&&!b[0].disabled;`,
);

/**
 * 「确认，下一步」是否已出现（**不看 disabled**）。
 *
 * 实测该按钮会长期携带 `disabled` 属性，同时样式是半透明 + `cursor:not-allowed`，
 * 但真实鼠标点击是有效的（点了会进商品表单）。按 `!disabled` 判断会空等到超时，
 * 所以就绪判断只要求它出现，真正的可用性由「点击后表单是否出现」验证。
 */
export const TB_NEXT_PRESENT = script(
  `return [...document.querySelectorAll('button')].filter(e=>shown(e)&&(e.innerText||'').trim()==='确认，下一步').length===1;`,
);

/** 读取 AI 给出的类目候选（选中项没有 normal 类）。
 *  必须和下面的点击用同一套 shown 过滤 —— 页面存在未布局的重复副本，
 *  一边过滤一边不过滤会让下标错位，点到别的候选项上。 */
export const TB_CATEGORY_PATHS = script(
  `return [...document.querySelectorAll('.path-name')].filter(shown).map((e,i)=>({i,text:(e.innerText||'').trim(),selected:!String(e.className).includes('normal'),readonly:String(e.className).includes('readonly')}));`,
);

/** 标记某个文本输入为可见实例，返回其唯一选择器（供 bridge.fill 用）。 */
export const TB_MARK_TEXT_INPUT = (fieldId: string, attribute: string) =>
  script(
    `const want=${JSON.stringify(fieldId)};const root=document.getElementById('sell-field-'+want);if(!root)return '';` +
      `const e=[...root.querySelectorAll('input,textarea')].find(x=>shown(x)&&!['checkbox','radio','file','hidden'].includes(x.type));` +
      `if(!e)return '';e.setAttribute(${JSON.stringify(attribute)},'1');return '['+${JSON.stringify(attribute)}+']';`,
  );

/** 读取表单字段快照，用于提交前核对与失败诊断。 */
export const TB_FORM_SNAPSHOT = script(
  `const read=id=>{const r=document.getElementById('sell-field-'+id);if(!r)return null;const i=[...r.querySelectorAll('input,textarea')].find(x=>shown(x)&&!['checkbox','radio','file','hidden'].includes(x.type));return i?i.value:null;};` +
    `const count=id=>{const r=document.getElementById('sell-field-'+id);return r?r.querySelectorAll('img').length:null;};` +
    `const guide=document.querySelector('#sell-field-guideImageGroup img');` +
    `return {url:location.href,title:read('title'),outerId:read('outerId'),code:read('p-13021751'),price:read('price'),quantity:read('quantity'),` +
    `slots:Object.fromEntries(${JSON.stringify(TAOBAO_IMAGE_SLOTS.map((s) => s.id))}.map(id=>[id,{count:count(id)}])),` +
    `guideIsPng:guide?/\\.png/.test(guide.src):null};`,
);

/** 表单的错误面板与逐字段错误，用于提交被拦下时定位。 */
export const TB_FORM_ERRORS = script(
  `const text=(document.body.innerText||'');const total=(text.match(/错误 \\((\\d+)\\)/)||[])[1]||'0';` +
    `const fields=[];for(const root of document.querySelectorAll('[id^="sell-field-"]')){if(!shown(root))continue;const t=(root.innerText||'').replace(/\\s+/g,' ').trim();` +
    `if(/必填项未填|必填项不能为空|不合法/.test(t))fields.push(root.id.replace('sell-field-','')+'::'+t.slice(0,80));}` +
    `const dialogs=[...document.querySelectorAll('[role=dialog]')].filter(shown).map(d=>(d.innerText||'').replace(/\\s+/g,' ').trim().slice(0,120));` +
    `return {total:Number(total),fields,dialogs};`,
);

/** 从成功页 URL 取商品 ID；没到成功页返回 null（兼容天猫 primaryId 与淘宝 itemId / id）。 */
export const TB_SUCCESS_ID = script(
  `const m=location.href.match(/success\\.htm\\?[^#]*(?:primaryId|itemId|id)=(\\d+)/i);return m?{id:m[1],url:location.href}:null;`,
);

// ─────────────────────────── 流程 ───────────────────────────

export type TaobaoPublishDeps = {
  bridge: BrowserBridge;
  directory: string;
  patch(values: Partial<Task>, message?: string): void;
  step<T>(name: string, work: () => Promise<T>, step?: TaskStep): Promise<T>;
  guard(): void;
  /** 只上报后端检查结果，不抛错；由流程自己决定哪些问题必须中断。 */
  check(key: string, status: 'passed' | 'failed' | 'not_applicable', message: string): void;
  /** 可选：仅在首次遇到新类目或属性变化时介入的类目属性 Agent。 */
  categoryAgent?: CategoryAttributeAgent;
};

/** 每个阶段名对应的 TaskStep，用于进度展示。 */
const STAGES: Record<string, TaskStep> = {
  打开发品页: 'resources',
  上传轮播图与详情图: 'images',
  核对类目与品牌: 'form',
  填写基础信息: 'basic',
  填写类目属性: 'basic',
  填写价格与库存: 'skus',
  填写物流与售后: 'services',
  核对图片落位: 'images',
  补充图片位: 'images',
  提交前校验: 'pre_save',
  提交保存草稿: 'save',
  读回草稿: 'draft_list',
};

/** 为淘宝类目规则生成稳定的缓存键：未填类目路径时用页面属性结构指纹隔离，避免不同类目共用 unknown 污染。 */
export function resolveTaobaoCategoryKey(category: string | undefined, schemaHash: string): string {
  const leaf = (category || '')
    .split(/\s*>\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  return leaf || `schema:${schemaHash}`;
}

export type TaobaoPageAttributeField = {
  id: string;
  label: string;
  value: string;
  hasSelect?: boolean;
  options?: string[];
};

/**
 * 仅在需要新类目适配时展开淘宝页面上的下拉框，读取完整可选项供 Agent 判断（已正式启用类目不触发）。
 * 优先探测必填字段，最多探测 20 个下拉框以控制页面耗时；单个失败静默跳过，不中断主流程。
 */
export async function probeTaobaoFieldOptions(
  fields: TaobaoPageAttributeField[],
  driver: {
    openAndReadOptions(fieldId: string): Promise<string[]>;
    closeOverlays(): Promise<void>;
  },
  maxFields = 20,
): Promise<TaobaoPageAttributeField[]> {
  const cloned = fields.map((f) => ({ ...f }));
  const candidates = cloned
    .filter((f) => f.hasSelect && !(f.options && f.options.length))
    .sort((a, b) => (/[*＊]/.test(b.label) ? 1 : 0) - (/[*＊]/.test(a.label) ? 1 : 0))
    .slice(0, maxFields);

  for (const field of candidates) {
    try {
      const options = await driver.openAndReadOptions(field.id);
      const unique = [
        ...new Set((options || []).map((o) => String(o || '').trim()).filter(Boolean)),
      ];
      if (unique.length) field.options = unique.slice(0, 60);
    } catch {
      // 单个异步/特殊下拉未能展开时不阻塞整单
    } finally {
      await driver.closeOverlays().catch(() => undefined);
    }
  }
  return cloned;
}

export class TaobaoPublish {
  constructor(private deps: TaobaoPublishDeps) {}

  private get bridge() {
    return this.deps.bridge;
  }

  /** 标记可见元素并返回唯一选择器。所有点击/填写都必须经过这里。 */
  private async markVisible(markCode: string): Promise<string> {
    const attribute = `data-tb-${Math.random().toString(36).slice(2, 10)}`;
    const code = markCode.replace(/__ATTR__/g, attribute);
    let selector: string;
    try {
      selector = await this.bridge.eval<string>(code);
    } catch (error) {
      // 把脚本原文带出来：这类报错多半是表达式拼装问题，没有原文根本没法定位。
      throw new ExecutionError(
        'form_changed',
        `定位控件失败：${(error as Error).message}\n脚本：${code.slice(0, 600)}`,
        'inspect_form',
        true,
      );
    }
    if (!selector)
      throw new ExecutionError('form_changed', '没有找到可见的目标控件', 'inspect_form');
    return selector;
  }

  /**
   * 关掉残留的浮层遮罩。它是透明 backdrop，会把真实鼠标点击全部吃掉，
   * 表现为「点了没反应」，极易被误判成选择器写错。
   */
  private async closeOverlays() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      // 有打开着的浮层时，遮罩是它自己的，按 Escape 会把刚打开的抽屉/下拉关掉。
      // 只清理「没有任何可见浮层」的遗留遮罩。
      const state = await this.bridge.eval<string>(
        script(
          `const open=[...document.querySelectorAll('[role=dialog],.next-overlay-wrapper,.next-select-popup-wrap')].some(shown)` +
            `||[...document.querySelectorAll('.options-item')].some(shown);` +
            `return JSON.stringify({backdrops:document.querySelectorAll('.next-overlay-backdrop').length,open});`,
        ),
      );
      const { backdrops, open } = JSON.parse(state) as { backdrops: number; open: boolean };
      if (!backdrops || open) return;
      await this.bridge.call('cdp', {
        method: 'Input.dispatchKeyEvent',
        params: { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
      });
      await this.bridge.call('cdp', {
        method: 'Input.dispatchKeyEvent',
        params: { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
      });
      await delay(200);
    }
  }

  /**
   * 打开焦点模拟。后台标签页收不到 CDP 的鼠标/键盘事件，
   * 不开这个开关时真实点击会「静默失效」——页面毫无反应，极易误判成选择器写错。
   */
  private async focusEmulation() {
    await this.bridge.call('cdp', {
      method: 'Emulation.setFocusEmulationEnabled',
      params: { enabled: true },
    });
  }

  /** 真实鼠标点击：计算元素中心后派发 CDP 事件。 */
  private async realClick(selector: string) {
    await this.focusEmulation();
    await this.closeOverlays();
    const point = await this.bridge.eval<string>(
      script(
        `const e=document.querySelector(${JSON.stringify(selector)});if(!e)return '';e.scrollIntoView({block:'center'});` +
          `const b=e.getBoundingClientRect();return JSON.stringify({x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)});`,
      ),
    );
    if (!point) throw new ExecutionError('form_changed', '目标控件已离开页面', 'inspect_form');
    const { x, y } = JSON.parse(point) as { x: number; y: number };
    for (const [type, buttons] of [
      ['mouseMoved', 0],
      ['mousePressed', 1],
      ['mouseReleased', 0],
    ] as const) {
      await this.bridge.call('cdp', {
        method: 'Input.dispatchMouseEvent',
        params: { type, x, y, button: 'left', buttons, clickCount: 1 },
      });
    }
  }

  /**
   * el.click() 与真实鼠标各试一轮，直到条件成立。
   *
   * 每次尝试都**重新定位**：点一下常常触发组件重渲染，原来的元素被替换掉，
   * 沿用旧选择器会点空并报「目标控件已离开页面」。
   */
  private async clickUntil(markCode: string, condition: string, label: string, attempts = 5) {
    const settled = () => this.bridge.eval<boolean>(script(`return !!(${condition});`));
    const tick = async () => {
      for (let i = 0; i < 4; i += 1) {
        await delay(200);
        if (await settled()) return true;
      }
      return false;
    };
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (await settled()) return;
      // 选择器点击失败不能让整轮中断：有些环境（Playwright 语义）会拒绝点击带
      // disabled 属性的元素，而这类按钮用真实鼠标点又是有效的 —— 留给下面的 realClick。
      try {
        await this.bridge.call('click', { selector: await this.markVisible(markCode) });
        if (await tick()) return;
      } catch {
        // 继续尝试真实鼠标点击
      }
      try {
        await this.realClick(await this.markVisible(markCode));
      } catch (error) {
        // 重渲染期间元素短暂消失属正常，交给下一轮重试。
        if (!(error instanceof ExecutionError)) throw error;
      }
      if (await tick()) return;
    }
    throw new ExecutionError('form_changed', `页面操作未生效：${label}`, 'inspect_form');
  }

  private waitFor(condition: string, timeout: number, message: string) {
    return this.bridge.wait(
      async () => await this.bridge.eval<boolean>(script(`return !!(${condition});`)),
      timeout,
      message,
    );
  }

  /** 真实键盘写入；Tab 提交/失焦。 */
  private async typeInto(markCode: string, value: string) {
    // bridge.fill(…, 'keyboard') 结束时会把焦点模拟关掉（内部 finally 里 disable），
    // 所以每次输入前后都重新打开 —— 否则后续的 CDP 键盘/鼠标事件会静默失效。
    await this.focusEmulation();
    const selector = await this.markVisible(markCode);
    await this.bridge.fill(selector, value, 'keyboard');
    await this.focusEmulation();
  }

  /** 等到条件成立返回 true；超时返回 false，不抛错。 */
  private async softWait(condition: string, timeout: number) {
    try {
      await this.waitFor(condition, timeout, '条件未在预期时间内成立');
      return true;
    } catch (error) {
      if (error instanceof ExecutionError && error.code === 'page_timeout') return false;
      throw error;
    }
  }

  /** 打开某个 Select 并读取当前可见的下拉可选项文本列表（用于新类目首次探测）。 */
  private async openAndReadSelectOptions(fieldId: string): Promise<string[]> {
    const trigger = `[...document.querySelectorAll('#sell-field-${fieldId} .next-select-trigger')].filter(shown).pop()`;
    const markTrigger = () =>
      script(
        `const e=${trigger};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
      );
    if (!(await this.softWait(`!!(${trigger})`, 2000))) return [];
    const triggerSelector = await this.markVisible(markTrigger());
    await this.clickUntil(
      markTrigger(),
      `(() => {const t=document.querySelector(${JSON.stringify(triggerSelector)});return !!t&&t.getAttribute('aria-expanded')==='true';})()`,
      `${fieldId} 下拉展开`,
    );
    await this.softWait(
      `[...document.querySelectorAll('.options-item')].filter(shown).length>0`,
      2500,
    );
    return await this.bridge.eval<string[]>(TB_VISIBLE_DROPDOWN_OPTIONS);
  }

  /** 打开某个 Select 并选中选项；值是否写入以「触发器文本变化」为准。 */
  private async selectOption(fieldId: string, value: string) {
    const trigger = `[...document.querySelectorAll('#sell-field-${fieldId} .next-select-trigger')].filter(shown).pop()`;
    const markTrigger = () =>
      script(
        `const e=${trigger};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
      );

    await this.waitFor(`!!(${trigger})`, 20000, `类目属性 ${fieldId} 未渲染`);
    const triggerSelector = await this.markVisible(markTrigger());
    await this.clickUntil(
      markTrigger(),
      `(() => {const t=document.querySelector(${JSON.stringify(triggerSelector)});return !!t&&t.getAttribute('aria-expanded')==='true';})()`,
      `${fieldId} 下拉展开`,
    );

    const option = `[...document.querySelectorAll('.options-item')].filter(shown).find(e=>(e.getAttribute('title')||(e.innerText||'').trim())===${JSON.stringify(value)})`;
    if (!(await this.softWait(`!!(${option})`, 6000))) {
      // 类目没有这个选项（例如「防水布」在足浴桶类目不存在）：不猜、不乱填。
      await this.closeOverlays();
      return false;
    }
    await this.bridge.call('click', {
      selector: await this.markVisible(
        script(
          `const e=${option};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
        ),
      ),
    });
    return await this.softWait(
      `(() => {const t=document.querySelector(${JSON.stringify(triggerSelector)});return !!t&&(t.innerText||'').includes(${JSON.stringify(value)});})()`,
      6000,
    );
  }

  /** 本机图片资源路径；缺图直接失败，不进入页面。 */
  private assetPath(product: Product, name: string): string {
    const asset = product.images?.[name];
    if (!asset) throw new ExecutionError('invalid_product', `商品图片缺失：${name}`);
    const file = path.join(this.deps.directory, 'assets', asset.id);
    if (!fs.existsSync(file))
      throw new ExecutionError('invalid_product', `商品图片缺失：${name}`, 'retry', true, { file });
    return file;
  }

  private check(key: string, status: 'passed' | 'failed' | 'not_applicable', message: string) {
    this.deps.check(key, status, message);
    if (status === 'failed')
      throw new ExecutionError('form_changed', message, 'inspect_form', true, { check: key });
  }

  /**
   * 执行一次「发布商品 → 保存草稿」。
   * 返回保存后的商品 ID；调用方负责把它写进任务。
   */
  async run(t: Task, _shop: Shop): Promise<{ goodsId: string; url: string }> {
    const product = t.productSnapshot;
    this.deps.guard();
    await this.focusEmulation();

    // 1) 本机资源与数据先校验，避免跑到一半才发现标题超长或缺图。
    const problem = taobaoTitleProblem(product.title);
    if (problem) throw new ExecutionError('invalid_product', problem, 'retry', true);
    const listing = taobaoListingSettings(product);
    if (!Object.hasOwn(TAOBAO_SHELF_TIME_INDEX, listing.shelfTime))
      throw new ExecutionError(
        'invalid_product',
        `不支持的上架时间：${listing.shelfTime}（可选 ${Object.keys(TAOBAO_SHELF_TIME_INDEX).join('、')}）`,
        'retry',
        true,
      );
    if (!Object.hasOwn(TAOBAO_DELIVERY_TIME_INDEX, listing.deliveryTime))
      throw new ExecutionError(
        'invalid_product',
        `不支持的发货时间：${listing.deliveryTime}（可选 ${Object.keys(TAOBAO_DELIVERY_TIME_INDEX).join('、')}）`,
        'retry',
        true,
      );
    const plan = taobaoImagePlan(product);
    if (!plan.main.length)
      throw new ExecutionError('invalid_product', '商品没有轮播图', 'retry', true);
    // 规格计划要在这里就定下来：不支持的多维度必须在动页面前失败，
    // 绝不能把多个 SKU 悄悄压成一条。
    const skuPlan = taobaoSkuPlan(product);
    if (skuPlan.kind === 'unsupported')
      throw new ExecutionError('invalid_product', skuPlan.reason, 'edit_product', true, {
        skuCount: product.skus?.length ?? 0,
      });
    const price = taobaoPrice(product);
    if (!price) throw new ExecutionError('invalid_product', '没有可用的单买价', 'retry', true);
    const mainFiles = plan.main.map((name) => this.assetPath(product, name));
    const detailFiles = plan.detail.map((name) => this.assetPath(product, name));

    // 2) 打开发品页并切到「以图发品」（自动识别淘宝 C 店 vs 天猫入口，跨平台报错时自动切换）。
    await this.deps.step(
      '打开发品页',
      async () => {
        const detected = await this.bridge
          .eval<{ publishUrl?: string; channel?: TaobaoPublishChannel | null }>(
            TB_DETECT_WORKBENCH_PUBLISH,
          )
          .catch(() => ({ publishUrl: '', channel: null as TaobaoPublishChannel | null }));
        const candidates = buildTaobaoPublishEntries(detected);
        let lastError = '发品页未打开';
        let opened = false;

        for (const entryUrl of candidates) {
          this.deps.guard();
          await this.bridge.navigate(entryUrl);
          try {
            const state = await this.bridge.wait(
              async () => {
                this.deps.guard();
                const s = await this.bridge.eval<{
                  url: string;
                  host: string;
                  error: string;
                  aiTab: boolean;
                  aiTabActive?: boolean;
                  uploadReady: boolean;
                  imageInputReady?: boolean;
                }>(TB_PUBLISH_ENTRY_STATE);
                if (s?.error || s?.aiTab || s?.uploadReady) return s;
                return false;
              },
              20000,
              `发品页未打开（${entryUrl}）`,
            );
            if (state.error) {
              lastError = `发品入口不匹配（${state.host}）：${state.error}`;
              continue;
            }
            if (state.aiTab && !state.imageInputReady) {
              await this.clickUntil(
                script(
                  `const e=[...document.querySelectorAll('.item-tab')].find(x=>shown(x)&&(x.innerText||'').trim()==='以图发品');if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
                ),
                `[...document.querySelectorAll('input[type=file]')].some(e=>{if(e.disabled||e.hasAttribute('data-tb-upload-carrier'))return false;const a=String(e.getAttribute('accept')||'').toLowerCase();return a.includes('image/')||(!a&&e.multiple);})`,
                '切换到以图发品',
              );
            }
            opened = true;
            break;
          } catch (error) {
            lastError = (error as Error).message || lastError;
          }
        }
        if (!opened) {
          throw new ExecutionError('form_changed', lastError, 'inspect_form', true);
        }
      },
      STAGES['打开发品页'],
    );

    // 3) 一次多传：系统会「剪裁并分装归类」，主图进 1:1主图、其余进宝贝详情。
    //    只传一张会导致详情页只有一张图，所以这里必须一次把所有图传上去（去重防重复图）。
    await this.deps.step(
      '上传轮播图与详情图',
      async () => {
        const located = await this.bridge
          .wait(
            async () => {
              this.deps.guard();
              const res = await this.bridge.eval<{
                selector: string;
                url: string;
                tabs: string[];
                inputs: Record<string, unknown>[];
              }>(TB_LOCATE_IMAGE_UPLOAD_INPUT);
              return res?.selector ? res : false;
            },
            15000,
            '找不到图片上传控件',
          )
          .catch(async (error) => {
            if (!(error instanceof ExecutionError && error.code === 'page_timeout')) throw error;
            const diag = await this.bridge
              .eval<{ url: string; tabs: string[]; inputs: Record<string, unknown>[] }>(
                TB_LOCATE_IMAGE_UPLOAD_INPUT,
              )
              .catch(() => ({ url: '', tabs: [], inputs: [] }));
            throw new ExecutionError(
              'form_changed',
              `找不到图片上传控件（页面共检测到 ${diag.inputs.length} 个文件输入框；当前页：${diag.url || '未知'}）`,
              'inspect_form',
              true,
              diag,
            );
          });
        const files = dedupeTaobaoUploadFiles(mainFiles, detailFiles).map((file) => ({
          path: file,
          name: path.basename(file),
        }));
        await this.bridge.uploadMany(located.selector, files);
        // 只等按钮出现，不等它「看起来可用」：实测「确认，下一步」会一直挂着
        // disabled 属性（且半透明、cursor:not-allowed），但点击实际有效。
        // 真正的判定交给下一步的「点击 → 等表单出现」。
        await this.waitFor(TB_NEXT_PRESENT, 90000, '图片上传后没有出现「确认，下一步」');
      },
      STAGES['上传轮播图与详情图'],
    );

    // 4) AI 确认页：类目 + 品牌 + 货号。
    await this.deps.step(
      '核对类目与品牌',
      async () => {
        await this.clickOnce(
          `[...document.querySelectorAll('button')].filter(e=>shown(e)).find(e=>(e.innerText||'').trim()==='确认，下一步')`,
          '进入 AI 确认页',
        );
        await this.waitFor(
          `document.querySelectorAll('.path-name').length>0`,
          40000,
          '类目候选未出现',
        );
        const candidates =
          await this.bridge.eval<{ text: string; selected: boolean; readonly: boolean }[]>(
            TB_CATEGORY_PATHS,
          );
        const index = matchTaobaoCategoryPath(
          candidates.map((c) => c.text),
          product.category,
        );
        if (index < 0)
          throw new ExecutionError(
            'form_changed',
            `后台类目候选中没有「${product.category}」，请人工确认类目`,
            'inspect_form',
            true,
            { candidates },
          );
        if (candidates[index]?.readonly)
          throw new ExecutionError(
            'form_changed',
            `类目「${candidates[index].text}」在后台不可选，请人工确认类目`,
            'inspect_form',
            true,
            { candidates },
          );
        if (!candidates[index].selected) {
          // 切换类目会弹确认框，而且会清空已填的货号 —— 顺序不能颠倒。
          await this.realClick(
            await this.markVisible(
              script(
                `const e=[...document.querySelectorAll('.path-name')].filter(shown)[${index}];if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
              ),
            ),
          );
          try {
            await this.waitFor(
              `[...document.querySelectorAll('button')].some(e=>shown(e)&&(e.innerText||'').trim()==='确定')`,
              8000,
              '切换类目确认框未出现',
            );
          } catch (error) {
            const now =
              await this.bridge.eval<{ text: string; selected: boolean }[]>(TB_CATEGORY_PATHS);
            throw new ExecutionError(
              'form_changed',
              '点击类目后没有出现「是否切换类目」确认框，可能在页面重渲染期间点空了',
              'inspect_form',
              true,
              { before: candidates, after: now },
            );
          }
          await this.clickOnce(
            `[...document.querySelectorAll('button')].filter(e=>shown(e)).find(e=>(e.innerText||'').trim()==='确定')`,
            '确认切换类目',
          );
        }
        // 品牌：该类目下通常只有一个授权品牌，但要写后回读，重渲染会把它清掉。
        const brand = await this.selectBrand();
        // 货号必须在类目切换之后填，并回读校验（切换类目会清空它）。
        await this.fillAndVerifyCode(product.code);
        try {
          // 同上：不能靠 disabled 判断可用性；直接点，点完用「表单是否出现」验证。
          const nextButton = `[...document.querySelectorAll('button')].filter(e=>shown(e)).find(e=>(e.innerText||'').trim()==='确认，下一步')`;
          await this.clickUntil(
            script(
              `const e=${nextButton};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
            ),
            `!!document.getElementById('sell-field-title')`,
            '「确认，下一步」进入商品表单',
          );
        } catch (error) {
          // 把确认页现场带出来：多半是品牌没选中或货号被重渲染清掉。
          const state = await this.bridge.eval<Record<string, unknown>>(
            script(
              `const text=e=>(e?.innerText||'').replace(/\s+/g,' ').trim();
             const brand=[...document.querySelectorAll('#struct-p-20000 .next-select-trigger')].find(shown);
             const code=[...document.querySelectorAll('input[name="p-13021751"]')].find(shown);
             const next=[...document.querySelectorAll('button')].filter(shown).find(e=>text(e)==='确认，下一步');
             return JSON.stringify({
               brand: brand ? text(brand) : null,
               brandExpanded: brand ? brand.getAttribute('aria-expanded') : null,
               code: code ? code.value : null,
               nextDisabled: next ? next.disabled : null,
               optionCount: [...document.querySelectorAll('.options-item')].filter(shown).length,
               backdrops: document.querySelectorAll('.next-overlay-backdrop').length,
             });`,
            ),
          );
          throw new ExecutionError(
            'form_changed',
            `「确认，下一步」未可用：${typeof state === 'string' ? state : JSON.stringify(state)}`,
            'inspect_form',
            true,
            { state },
          );
        }
        this.check('category', 'passed', `类目：${candidates[index].text}`);
        this.check('brand', 'passed', `品牌=${brand}（取自该类目的店铺授权项）`);
      },
      STAGES['核对类目与品牌'],
    );

    // 5) 基础信息。
    await this.deps.step(
      '填写基础信息',
      async () => {
        await this.typeInto(markInputScript('title'), product.title);
        await this.typeInto(markInputScript('outerId'), product.outerId?.trim() || product.code);
      },
      STAGES['填写基础信息'],
    );

    // 6) 类目属性：逐个按「属性名」在页面上找同名字段，再按选项选值。
    //    遇到未适配新类目时，先展开下拉框采集完整可选项，再交由 CategoryAttributeAgent 生成候选规则。
    let taobaoCategoryKey = '';
    let taobaoAdaptedRecipe: CategoryRecipe | undefined;
    await this.deps.step(
      '填写类目属性',
      async () => {
        const rawFields = await this.bridge.eval<TaobaoPageAttributeField[]>(
          TB_CATEGORY_ATTRIBUTE_FIELDS,
        );
        let fields = rawFields;
        const wanted = taobaoAttributePlan(product);
        if (this.deps.categoryAgent && fields.length) {
          const baseSchemaFields = schemaFieldsFromTaobao(fields);
          const baseSchemaHash = computeSchemaHash(baseSchemaFields);
          taobaoCategoryKey = resolveTaobaoCategoryKey(product.category, baseSchemaHash);
          if (
            this.deps.categoryAgent.needsOptionProbe(
              'taobao',
              taobaoCategoryKey,
              baseSchemaFields,
              baseSchemaHash,
            ) &&
            fields.some((f) => f.hasSelect)
          ) {
            this.deps.patch({}, '新类目首次适配：正在读取页面属性下拉可选项…');
            fields = await probeTaobaoFieldOptions(fields, {
              openAndReadOptions: (id) => this.openAndReadSelectOptions(id),
              closeOverlays: () => this.closeOverlays(),
            });
          }
          const schemaFields = schemaFieldsFromTaobao(fields);
          const adapted = await this.deps.categoryAgent.resolveForCategory({
            platform: 'taobao',
            categoryKey: taobaoCategoryKey,
            categoryPath: product.category || taobaoCategoryKey,
            schemaFields,
            schemaHashOverride: baseSchemaHash,
            product,
            log: (message) => this.deps.patch({}, message),
          });
          taobaoAdaptedRecipe = adapted.recipe;
          const normalizeName = (value: string) => (value || '').replace(/[\s*＊()（）【】]/g, '');
          for (const [name, value] of Object.entries(adapted.attributes)) {
            if (!value) continue;
            const existing = wanted.find((w) => normalizeName(w.name) === normalizeName(name));
            if (existing) {
              if (existing.value !== value) {
                existing.aliases = [...new Set([existing.value, ...(existing.aliases || [])])];
                existing.value = value;
              }
            } else if (fields.some((f) => normalizeName(f.label) === normalizeName(name))) {
              wanted.push({ name, value });
            }
          }
        }
        if (!wanted.length) {
          this.check('attributes', 'not_applicable', '商品资料未提供类目属性');
          return;
        }
        const filled: string[] = [];
        const missingField: string[] = [];
        const missingOption: string[] = [];
        for (const item of wanted) {
          // 精确匹配（去掉空白与必填标记）。原先用 startsWith，属性名互为前缀时
          // 会把值写进错误的字段，而且不会有任何提示。
          const normalize = (value: string) => (value || '').replace(/[\s*＊()（）【】]/g, '');
          const field = fields.find((f) => normalize(f.label) === normalize(item.name));
          if (!field) {
            missingField.push(item.name);
            continue;
          }
          const candidates = [item.value, ...(item.aliases || [])];
          if (candidates.includes(field.value)) {
            filled.push(`${item.name}=${field.value}`);
            continue;
          }
          let matchedValue = '';
          for (const candidate of candidates) {
            if (await this.selectOption(field.id, candidate)) {
              matchedValue = candidate;
              break;
            }
          }
          if (matchedValue) filled.push(`${item.name}=${matchedValue}`);
          else missingOption.push(`${item.name}=${item.value}`);
        }
        const notes = [
          filled.length ? `已填 ${filled.join('、')}` : '',
          missingOption.length ? `类目无此选项、已跳过 ${missingOption.join('、')}` : '',
          missingField.length ? `该类目无此属性 ${missingField.join('、')}` : '',
        ].filter(Boolean);
        this.check(
          'attributes',
          filled.length ? 'passed' : 'failed',
          notes.join('；') || '没有可填写的类目属性',
        );
      },
      STAGES['填写类目属性'],
    );

    // 7) 价格与库存。单规格需手填数量，且这个值会在后续操作里被重置，
    //    所以放在最后、并在提交前回读。
    await this.deps.step(
      '填写价格与库存',
      async () => {
        const multi = skuPlan.kind === 'dimensions';
        if (multi) {
          await this.createSkuSpecs(skuPlan.dimensions);
          await this.fillSkuRows(skuPlan.rows);
        }
        await this.typeInto(markInputScript('price'), price);
        // 多规格时「商品数量」由 SKU 表自动汇总，后台把它渲染成只读，写不进去也没必要写。
        if (multi) {
          const actual = await this.readFieldValue('quantity');
          if (Number(actual) !== taobaoQuantity(product))
            throw new ExecutionError(
              'form_changed',
              `多规格商品的商品数量未按 SKU 汇总：页面为 ${actual || '空'}，期望 ${taobaoQuantity(product)}`,
              'inspect_form',
              true,
            );
        } else {
          await this.typeInto(markInputScript('quantity'), String(taobaoQuantity(product)));
        }
        this.check(
          'skus',
          'passed',
          multi && skuPlan.kind === 'dimensions'
            ? `多规格 ${skuPlan.dimensions.map((d) => d.name).join(' × ')}：${skuPlan.rows
                .map((row) => `${row.values.join('/')} ¥${row.price} 库存 ${row.quantity}`)
                .join('；')}；一口价 ${price}`
            : `单规格：一口价 ${price}、商品数量 ${taobaoQuantity(product)}`,
        );
      },
      STAGES['填写价格与库存'],
    );

    // 8) 物流：提取方式、上架时间、发货时间、发货地。兼容天猫（tmExtractWay/tmDeliveryTime/auctionPoint）与淘宝 C 店字段。
    await this.deps.step(
      '填写物流与售后',
      async () => {
        const fieldFlags = await this.bridge.eval<{
          extractWayId: string;
          deliveryTimeId: string;
          hasShelfTime: boolean;
          hasAuctionPoint: boolean;
          hasLocation: boolean;
        }>(
          script(
            `const pick=(...ids)=>ids.find(id=>!!document.getElementById('sell-field-'+id))||'';` +
              `return {extractWayId:pick('tmExtractWay','extractWay'),deliveryTimeId:pick('tmDeliveryTime','deliveryTime'),hasShelfTime:!!document.getElementById('sell-field-shelfTime'),hasAuctionPoint:!!document.getElementById('sell-field-auctionPoint'),hasLocation:!!document.getElementById('sell-field-location')};`,
          ),
        );
        const mail = listing.extractWay === '电子交易凭证' ? '电子交易凭证' : '邮寄';
        if (fieldFlags.extractWayId) {
          await this.clickUntil(
            script(
              `const e=[...document.querySelectorAll('#sell-field-${fieldFlags.extractWayId} label')].filter(shown).find(x=>(x.innerText||'').trim()===${JSON.stringify(mail)});if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
            ),
            `(() => {const r=document.getElementById('sell-field-${fieldFlags.extractWayId}');if(!r)return false;const l=[...r.querySelectorAll('label')].find(x=>(x.innerText||'').trim()===${JSON.stringify(mail)});const b=l&&l.querySelector('input[type=checkbox],input[type=radio]');return !!(b&&b.checked);})()`,
            `提取方式=${mail}`,
          );
        }
        if (fieldFlags.hasShelfTime) {
          await this.pickRadioByLabel('shelfTime', listing.shelfTime, TAOBAO_SHELF_TIME_INDEX);
        }
        if (fieldFlags.deliveryTimeId) {
          await this.pickRadioByLabel(
            fieldFlags.deliveryTimeId,
            listing.deliveryTime,
            TAOBAO_DELIVERY_TIME_INDEX,
          );
        }
        // 运费承担：勾选「邮寄」后这一组单选才会出现，默认选中「卖家承担」。
        // 不写的话资料里的「买家承担」会被静默忽略，商品按包邮提交。
        const freightBearer = fieldFlags.extractWayId
          ? await this.pickFreightBearer(listing.freightBearer, fieldFlags.extractWayId)
          : { picked: false };
        // 返点比例：仅天猫必填（默认 0.5），淘宝 C 店页面没有该字段。
        if (fieldFlags.hasAuctionPoint) {
          await this.typeInto(markInputScript('auctionPoint'), listing.auctionPoint);
        }
        if (fieldFlags.hasLocation) {
          await this.selectShippingOrigin(listing.originProvince, listing.originCity);
        }
        this.check(
          'shipping',
          'passed',
          `提取方式=${listing.extractWay}，上架时间=${listing.shelfTime}，发货时间=${listing.deliveryTime}${
            fieldFlags.hasAuctionPoint ? `，返点 ${listing.auctionPoint}%` : ''
          }${
            fieldFlags.hasLocation
              ? `，发货地 ${listing.originProvince}/${listing.originCity}${
                  listing.originFromProduct ? '' : '（商品资料未填，用了兜底值，请核对）'
                }`
              : ''
          }`,
        );
        this.check(
          'freight',
          freightBearer.picked ? 'passed' : 'not_applicable',
          freightBearer.picked
            ? `运费承担=${listing.freightBearer}${
                listing.freightBearer === '买家承担'
                  ? '；运费模板需在后台人工确认，本版不自动选择'
                  : ''
              }`
            : `运费承担选项未在页面上找到，沿用后台默认；资料值=${listing.freightBearer}`,
        );
      },
      STAGES['填写物流与售后'],
    );

    // 9) 图片落位核对：这一步专门防「详情图被分装到别的槽位」。
    await this.deps.step(
      '核对图片落位',
      async () => {
        const snapshot = await this.bridge.eval<{
          slots: Record<string, { count: number }>;
          guideIsPng: boolean | null;
        }>(TB_FORM_SNAPSHOT);
        const problems = taobaoImageProblems(snapshot.slots);
        if (problems.length)
          throw new ExecutionError(
            'form_changed',
            `图片落位不正确：${problems.join('；')}`,
            'inspect_form',
            true,
            {
              slots: snapshot.slots,
            },
          );
        // 商品资料里给了这几位但流程没上传：如实写进说明，不假装核对过。
        this.check(
          'images',
          'passed',
          taobaoImageSummary(snapshot.slots, {
            threeToFourImages: (product.threeToFour || []).length,
            yinHeWhiteBgImage: (product.whiteBg || []).length,
            uspImageV3: (product.usp || []).length,
          }),
        );
      },
      STAGES['核对图片落位'],
    );

    // 9.5) 补充图片位：3:4主图 / 白底图 / 卖点图。
    //      这几位在页面上的上传控件位于**跨域 iframe**（图片空间 sucai-selector-ng）里，
    //      当前运行时无法操作 iframe 内的 DOM。所以走接口：
    //        ① 用 stream-upload.taobao.com 上传本地图片拿 alicdn url
    //        ② 在提交前给 XHR 打补丁，把 url 写进 jsonBody 的对应字段
    //      实测字段名见 verification/taobao-20261006/publish-flow/图片位上传调研.md。
    await this.deps.step(
      '补充图片位',
      async () => {
        const extra: {
          threeToFourImages?: { url: string; pix: string; name: string }[];
          whiteBgImage?: { url: string; pix: string; name: string }[];
          auctionVideos?: {
            videoInfo: { videoId: number; sceneCode: string; sceneName: string };
            videoType: string;
          }[];
        } = {};
        const notes: string[] = [];

        const upload = async (names: string[], label: string) => {
          const done: { url: string; pix: string; name: string }[] = [];
          for (const name of names) {
            const file = this.assetPath(product, name);
            const uploaded = await this.uploadImageToLibrary(file);
            if (!uploaded) {
              notes.push(`${label}「${name}」上传失败`);
              continue;
            }
            done.push(uploaded);
          }
          return done;
        };

        const threeToFour = await upload(product.threeToFour || [], '3:4主图');
        if (threeToFour.length) extra.threeToFourImages = threeToFour;
        const whiteBg = await upload(product.whiteBg || [], '白底图');
        if (whiteBg.length) extra.whiteBgImage = whiteBg;

        // 商品视频：只按 videoId 挂载（视频需先存在于视频空间）。
        // 实测结构见 图片位上传调研.md；最小可用字段是 videoInfo.videoId + videoType。
        const videoId = String(product.videoId || '').trim();
        if (/^\d{6,}$/.test(videoId))
          extra.auctionVideos = [
            {
              videoInfo: {
                videoId: Number(videoId),
                sceneCode: 'auctionVideos',
                sceneName: 'auctionVideos',
              },
              videoType: '宝贝讲解',
            },
          ];

        // 卖点图（功能卖点图）后台只有 AI「制作卖点图」入口，没有本地上传，本版不做。
        const pending: string[] = [];

        if (extra.threeToFourImages || extra.whiteBgImage || extra.auctionVideos)
          await this.installSubmitImagePatch(extra);
        if (!extra.threeToFourImages && !extra.whiteBgImage && !pending.length) {
          this.check('extra_images', 'not_applicable', '商品资料未提供 3:4主图 / 白底图 / 卖点图');
          return;
        }
        this.check(
          'extra_images',
          notes.length ? 'failed' : 'passed',
          [
            extra.threeToFourImages
              ? `3:4主图 ${extra.threeToFourImages.length} 张（接口落位）`
              : '',
            extra.whiteBgImage ? `白底图 ${extra.whiteBgImage.length} 张（接口落位）` : '',
            extra.auctionVideos
              ? `商品视频 1 个（videoId ${extra.auctionVideos[0].videoInfo.videoId}）`
              : '',
            pending.length ? `${pending.join('、')}：提交字段尚未定位，需人工补` : '',
            notes.length ? `失败：${notes.join('；')}` : '',
          ]
            .filter(Boolean)
            .join('；'),
        );
      },
      STAGES['补充图片位'],
    );

    // 10) 提交。
    return await this.deps.step(
      '提交保存草稿',
      async () => {
        const errors = await this.bridge.eval<{
          total: number;
          fields: string[];
          dialogs: string[];
        }>(TB_FORM_ERRORS);
        if (errors.total > 0)
          throw new ExecutionError(
            'form_changed',
            `提交前仍有 ${errors.total} 个校验错误：${errors.fields.join('；') || errors.dialogs.join('；')}`,
            'inspect_form',
            true,
            errors,
          );
        // 真正点击提交前再落盘保存意图：前期类目/表单失败不误标为「保存结果待核对」。
        this.deps.patch(
          { saveAttemptedAt: new Date().toISOString(), phase: '正在提交保存草稿' },
          '已进入提交阶段',
        );
        await this.clickOnce(
          `[...document.querySelectorAll('button')].filter(e=>shown(e)).find(e=>(e.innerText||'').trim()==='提交')`,
          '提交',
        );
        const saved = await this.bridge.wait(
          async () => await this.bridge.eval<{ id: string; url: string } | null>(TB_SUCCESS_ID),
          40000,
          '提交后未进入成功页',
        );
        this.deps.patch({ goodsId: saved.id, formUrl: saved.url, phase: '已保存草稿' });
        if (taobaoCategoryKey && taobaoAdaptedRecipe) {
          this.deps.categoryAgent?.markVerified('taobao', taobaoCategoryKey, taobaoAdaptedRecipe);
        }
        return { goodsId: saved.id, url: saved.url };
      },
      STAGES['提交保存草稿'],
    );
  }

  /**
   * 上传一张本地图片到天猫图片空间，返回可直接写进提交 payload 的 url / pix。
   *
   * 为什么用自建隐藏 input 承载文件：CDP 只能对 `input[type=file]` 落文件，而页面自带的
   * 两个隐藏 input 属于「吊牌图」和「产品确认」，借用会触发它们各自的 onChange。
   * 这里新建一个游离 input 只当文件载体，用完即删，不干扰页面。
   */
  private async uploadImageToLibrary(
    file: string,
  ): Promise<{ url: string; pix: string; name: string } | null> {
    const CARRIER = 'data-tb-upload-carrier';
    const UPLOAD_URL =
      'https://stream-upload.taobao.com/api/upload.api?_input_charset=utf-8&appkey=tu' +
      '&autoCompress=false&compress=false&folderId=0&picCompress=true&watermark=false';
    await this.bridge.eval(
      script(
        `const old=document.querySelector('[${CARRIER}]');if(old)old.remove();` +
          `const i=document.createElement('input');i.type='file';i.setAttribute('${CARRIER}','1');` +
          `i.style.position='fixed';i.style.left='-9999px';document.body.appendChild(i);` +
          `window.__tbUploadResult=undefined;return true;`,
      ),
    );
    await this.bridge.uploadMany(`input[${CARRIER}]`, [{ path: file, name: path.basename(file) }]);
    // 结果回填到 window 再轮询：不依赖页面 eval 是否 awaitPromise。
    await this.bridge.eval(
      script(
        `const i=document.querySelector('[${CARRIER}]');` +
          `if(!i||!i.files||!i.files.length){window.__tbUploadResult=null;return true;}` +
          `const fd=new FormData();fd.append('file',i.files[0]);` +
          `fetch(${JSON.stringify(UPLOAD_URL)},{method:'POST',credentials:'include',body:fd})` +
          `.then(r=>r.json()).then(j=>{window.__tbUploadResult=(j&&j.success&&j.object)?` +
          `{url:j.object.url,pix:j.object.pix,name:j.object.fileName}:null;})` +
          `.catch(()=>{window.__tbUploadResult=null;});return true;`,
      ),
    );
    const result = await this.bridge.wait(
      async () =>
        await this.bridge.eval<{ url: string; pix: string; name: string } | null>(
          script(`return window.__tbUploadResult===undefined?null:window.__tbUploadResult;`),
        ),
      45000,
      `图片上传超时：${path.basename(file)}`,
    );
    await this.bridge.eval(
      script(`const i=document.querySelector('[${CARRIER}]');if(i)i.remove();return true;`),
    );
    return result;
  }

  /**
   * 提交前给 XHR 打补丁：命中 `/tmall/submit.htm` 时把图片位写进 `jsonBody`。
   *
   * 只补图片字段，其余 80 多个字段仍由页面自己组装 —— 比重建 51KB payload 风险小得多。
   * 字段名来自实测抓包（见 图片位上传调研.md）。
   */
  private async installSubmitImagePatch(extra: Record<string, unknown>) {
    await this.bridge.eval(
      script(
        `window.__tbExtraImages=${JSON.stringify(extra)};` +
          `if(window.__tbPatchInstalled)return true;window.__tbPatchInstalled=true;` +
          `const open=XMLHttpRequest.prototype.open;` +
          `XMLHttpRequest.prototype.open=function(m,u){this.__tbUrl=String(u||'');return open.apply(this,arguments);};` +
          `const send=XMLHttpRequest.prototype.send;` +
          `XMLHttpRequest.prototype.send=function(body){` +
          `try{` +
          `if(typeof body==='string'&&String(this.__tbUrl||'').indexOf('submit.htm')>=0&&body.indexOf('jsonBody=')>=0){` +
          `const p=new URLSearchParams(body);const j=JSON.parse(p.get('jsonBody'));` +
          `const x=window.__tbExtraImages||{};` +
          `if(x.threeToFourImages&&x.threeToFourImages.length)j.threeToFourImages=x.threeToFourImages;` +
          `if(x.whiteBgImage&&x.whiteBgImage.length)j.yinHeWhiteBgImage=x.whiteBgImage;` +
          `if(x.auctionVideos&&x.auctionVideos.length)j.auctionVideos=x.auctionVideos;` +
          `p.set('jsonBody',JSON.stringify(j));body=p.toString();` +
          `}else if(this.__tbUrl&&String(this.__tbUrl).indexOf('submit.htm')>=0){` +
          `const x=window.__tbExtraImages||{};window.__tbPatchMissed=true;` +
          `}` +
          `}catch(e){window.__tbPatchError=String(e&&e.message||e);}` +
          `return send.call(this,body);};return true;`,
      ),
    );
  }

  /** 货号写入并回读校验；切换类目会清空它，所以允许重试。 */
  private async fillAndVerifyCode(code: string) {
    const read = script(
      `const e=[...document.querySelectorAll('input[name="p-13021751"]')].find(shown);return e?e.value:'';`,
    );
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if ((await this.bridge.eval<string>(read)) === code) return;
      await this.typeInto(markCodeScript(), code);
      await delay(400);
    }
    const current = await this.bridge.eval<string>(read);
    if (current !== code)
      throw new ExecutionError(
        'form_changed',
        `货号写入失败：期望 ${code}，实际 ${current}`,
        'inspect_form',
      );
  }

  /**
   * 在「+ 创建规格」抽屉里建单维度多值规格。
   *
   * 交互机制（受控侦察实测，见 verification/taobao-20261006/publish-flow/多规格实跑记录.md）：
   *   · 自定义模式初始有 1 个「输入规格」框，此时「添加」按钮是 **disabled**；
   *   · 写入一个值并**按 Tab** 提交后，商品规格(N) +1，「添加」才变为 enabled；
   *   · 点「添加」会新增一个**空**输入框，按钮随即重新变 disabled；
   *   · 下一个值必须写进**新出现的那个输入框** —— 写回原来的框只会改掉上一个值，
   *     计数不会增加（这正是第一版实现踩的坑）。
   * 因此顺序固定为「提交上一个 → 等按钮可用 → 点添加 → 写进最后一个框」。
   */
  private async createSkuSpecs(dimensions: TaobaoSkuDimension[]) {
    // 用抽屉自己的类名定位，取**最后一个**实例：上一次运行可能留下没关的抽屉。
    const DRAWER = `[...document.querySelectorAll('.sku-decouple-drawer')].pop()`;
    await this.clickUntil(
      script(
        `const e=[...document.querySelectorAll('#sell-field-sku button')].filter(shown).find(x=>/创建规格/.test((x.innerText||'').trim()));if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
      ),
      `!!${DRAWER}`,
      '打开创建规格抽屉',
    );

    // 类目提供哪些标准销售属性（.prop-item），决定能不能用「分层展示」建多维度。
    const available = await this.bridge.eval<string[]>(
      script(
        `const d=${DRAWER};if(!d)return [];return [...d.querySelectorAll('.prop-item')].map(e=>(e.innerText||'').trim());`,
      ),
    );
    const missing = dimensions.map((d) => d.name).filter((name) => !available.includes(name));

    if (!missing.length) {
      await this.createSkuValuesInStandardMode(DRAWER, dimensions);
      return;
    }
    if (dimensions.length === 1) {
      // 单维度且类目没有同名标准属性（如「容量」）：走自定义填写规格，维度名由后台给。
      await this.createSkuValuesInCustomMode(DRAWER, dimensions[0].values);
      return;
    }
    throw new ExecutionError(
      'invalid_product',
      `类目没有提供销售属性：${missing.join('、')}（该类目可选 ${available.join('、') || '无'}）。` +
        `多维度规格必须使用类目的标准销售属性，请改用后台已有的属性名，或人工在后台建规格`,
      'edit_product',
      true,
      { available, wanted: dimensions.map((d) => d.name) },
    );
  }

  /**
   * 自定义填写规格（单维度）。受控侦察实测的交互：
   *   · 初始 1 个「输入规格」框，此时「添加」按钮是 **disabled**；
   *   · 写入一个值并**按 Tab** 提交后，商品规格(N) +1，「添加」才变为 enabled；
   *   · 点「添加」会新增一个**空**输入框，按钮随即重新变 disabled；
   *   · 下一个值必须写进**新出现的那个输入框** —— 写回原来的框只会改掉上一个值。
   * 因此顺序固定为「提交上一个 → 等按钮可用 → 点添加 → 写进最后一个框」。
   */
  private async createSkuValuesInCustomMode(DRAWER: string, values: string[]) {
    const valueInputs = `[...((${DRAWER}||{querySelectorAll:()=>[]}).querySelectorAll('input')||[])].filter(e=>shown(e)&&e.placeholder==='输入规格')`;
    const lastInput = `(() => {const e=${valueInputs};if(!e.length)return '';const t=e[e.length-1];t.setAttribute('__ATTR__','1');return '[__ATTR__]';})()`;
    const addButton = `[...((${DRAWER}||{querySelectorAll:()=>[]}).querySelectorAll('button.add')||[])].find(shown)`;
    const addEnabled = `(() => {const b=${addButton};return !!b&&!b.disabled;})()`;
    const specSnippet = `(() => {const d=${DRAWER};if(!d)return '';const t=d.innerText||'';const i=t.indexOf('商品规格(');return i<0?'':t.slice(i+5,i+10);})()`;
    const customReady = `(() => {const d=${DRAWER};if(!d)return false;const r=d.querySelectorAll('.select-mode input[type=radio]');if(!(r[0]&&r[0].checked))return false;return ${valueInputs}.length>0;})()`;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await this.bridge.eval<boolean>(script(`return ${customReady};`))) break;
      await this.clickUntil(
        script(
          `const e=${DRAWER}.querySelectorAll('.select-mode label')[0];if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
        ),
        customReady,
        '切到自定义填写规格',
      );
    }
    if (!(await this.bridge.eval<boolean>(script(`return ${customReady};`))))
      throw new ExecutionError(
        'form_changed',
        `未能切到「自定义填写规格」模式：${await this.drawerText(DRAWER)}`,
        'inspect_form',
        true,
      );

    for (const [index, value] of values.entries()) {
      if (index > 0) {
        if (!(await this.softWait(addEnabled, 8000)))
          throw new ExecutionError(
            'form_changed',
            `准备第 ${index + 1} 个规格值时「添加」按钮一直不可用，上一个值可能没提交成功`,
            'inspect_form',
            true,
          );
        // clickOnce 接的是**元素表达式**，不是「标记并返回选择器」的脚本 —— 传错会被再包一层。
        await this.clickOnce(addButton, `增加第 ${index + 1} 个规格值`);
        if (!(await this.softWait(`${valueInputs}.length===${index + 1}`, 8000)))
          throw new ExecutionError(
            'form_changed',
            `点「添加」后没有出现第 ${index + 1} 个规格值输入框`,
            'inspect_form',
            true,
          );
      }
      const before = await this.readSnippetNumber(specSnippet);
      await this.typeRaw(await this.markVisible(script(`return ${lastInput};`)), value);
      if (!(await this.waitForSnippetNumber(specSnippet, before + 1, 8000)))
        throw new ExecutionError(
          'form_changed',
          `规格值「${value}」没有提交：商品规格计数仍是 ${before}`,
          'inspect_form',
          true,
        );
    }
    await this.confirmSkuCreation(DRAWER, values.length);
  }

  /**
   * 选择标准属性构建规格（分层展示）。多维度走这条。
   *
   * 受控侦察实测（沐浴桶/沐浴盆类目，提供 颜色 + 适用体重 两个属性）：
   *   · `.prop-item` 是**多选开关**，勾几个就有几个维度；`属性 N/M` 是已选/可选数；
   *   · 每个已选属性在 `.sell-component-sale-props` 下有自己的 `.common-wrap`，
   *     里面有 `.props-label «颜色(0)»` 与值输入框（颜色是「主色(必选)」、适用体重是「规格」）；
   *   · 值同样是「写一个 + Tab 提交」，提交后该属性的 (N) 增加、其「添加」按钮才可用。
   */
  private async createSkuValuesInStandardMode(DRAWER: string, dimensions: TaobaoSkuDimension[]) {
    const standardReady = `(() => {const d=${DRAWER};if(!d)return false;const r=d.querySelectorAll('.select-mode input[type=radio]');return !!(r[1]&&r[1].checked);})()`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await this.bridge.eval<boolean>(script(`return ${standardReady};`))) break;
      await this.clickUntil(
        script(
          `const e=${DRAWER}.querySelectorAll('.select-mode label')[1];if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
        ),
        standardReady,
        '切到选择标准属性构建规格',
      );
    }

    // 勾选每个维度对应的销售属性
    for (const dimension of dimensions) {
      const item = `[...${DRAWER}.querySelectorAll('.prop-item')].find(e=>(e.innerText||'').trim()===${JSON.stringify(dimension.name)})`;
      const selected = `(() => {const e=${item};return !!e&&String(e.className).includes('selected');})()`;
      if (await this.bridge.eval<boolean>(script(`return ${selected};`))) continue;
      await this.clickOnce(item, `勾选销售属性 ${dimension.name}`);
      if (!(await this.softWait(selected, 8000)))
        throw new ExecutionError(
          'form_changed',
          `销售属性「${dimension.name}」勾选失败：${await this.drawerText(DRAWER)}`,
          'inspect_form',
          true,
        );
    }
    await this.softWait(
      `[...${DRAWER}.querySelectorAll('.props-label')].length>=${dimensions.length}`,
      10000,
    );

    for (const dimension of dimensions) {
      const wrap = `(() => {const d=${DRAWER};if(!d)return null;const ws=[...d.querySelectorAll('.sell-component-sale-props .common-wrap')];return ws.find(w=>{const l=w.querySelector('.props-label');return !!l&&(l.innerText||'').trim().startsWith(${JSON.stringify(dimension.name)});})||null;})()`;
      const labelSnippet = `(() => {const w=${wrap};if(!w)return '';const l=w.querySelector('.props-label');if(!l)return '';const t=l.innerText||'';const i=t.indexOf('(');return i<0?'':t.slice(i+1,i+4);})()`;
      // 该属性的值输入框：可见、非复选/单选、且不是「备注」框
      const valueInputs = `[...((${wrap}||{querySelectorAll:()=>[]}).querySelectorAll('input')||[])].filter(e=>shown(e)&&!['checkbox','radio','file','hidden'].includes(e.type)&&!(e.placeholder||'').startsWith('备注'))`;
      const lastInput = `(() => {const e=${valueInputs};if(!e.length)return '';const t=e[e.length-1];t.setAttribute('__ATTR__','1');return '[__ATTR__]';})()`;
      const addButton = `[...((${wrap}||{querySelectorAll:()=>[]}).querySelectorAll('button.add')||[])].find(shown)`;
      const addEnabled = `(() => {const b=${addButton};return !!b&&!b.disabled;})()`;

      for (const [index, value] of dimension.values.entries()) {
        if (index > 0) {
          if (!(await this.softWait(addEnabled, 8000)))
            throw new ExecutionError(
              'form_changed',
              `属性「${dimension.name}」准备第 ${index + 1} 个值时「添加」不可用`,
              'inspect_form',
              true,
            );
          await this.clickOnce(addButton, `为 ${dimension.name} 增加第 ${index + 1} 个值`);
          if (!(await this.softWait(`${valueInputs}.length===${index + 1}`, 8000)))
            throw new ExecutionError(
              'form_changed',
              `属性「${dimension.name}」点「添加」后没有出现第 ${index + 1} 个值输入框`,
              'inspect_form',
              true,
            );
        }
        const before = await this.readSnippetNumber(labelSnippet);
        await this.typeRaw(await this.markVisible(script(`return ${lastInput};`)), value);
        if (!(await this.waitForSnippetNumber(labelSnippet, before + 1, 8000))) {
          // 有些销售属性不是自由文本：例如「适用体重」是「下限—上限 + 单位(kg)」的
          // 区间型，`[规格]` 输入框只是展开触发器，单击后会展开两个「请输入数量」框
          // 和一个单位下拉（见 verification/.../probe-weight-input2.jpg）。
          // 往触发框里塞文字永远不会生效，这里要给出可以照着做的说明。
          const kind = await this.detectValueInputKind(wrap);
          throw new ExecutionError(
            'form_changed',
            kind === 'range'
              ? `属性「${dimension.name}」是**数值区间型**销售属性（下限—上限＋单位），本版只支持自由文本型属性；` +
                  `请改用自由文本型属性（如 颜色 / 尺寸 / 容量），或人工在后台建规格`
              : `属性「${dimension.name}」的值「${value}」没有提交（计数仍为 ${before}；取值形态判定为 ${kind}）`,
            'inspect_form',
            true,
            { dimension: dimension.name, value, kind },
          );
        }
      }
    }

    const expected = dimensions.reduce((count, d) => count * d.values.length, 1);
    await this.confirmSkuCreation(DRAWER, expected);
  }

  /** 点「确认创建」并等 SKU 表按预期生成。 */
  private async confirmSkuCreation(DRAWER: string, expectedRows: number) {
    await this.clickOnce(
      `[...${DRAWER}.querySelectorAll('button')].find(x=>(x.innerText||'').trim()==='确认创建')`,
      '确认创建规格',
    );
    await this.waitFor(
      `document.querySelectorAll('#sell-field-sku table tbody tr').length===${expectedRows}`,
      30000,
      `规格表格未按预期生成（期望 ${expectedRows} 行）`,
    );
  }

  /** 抽屉的当前文案，用于失败诊断。 */
  private async drawerText(DRAWER: string): Promise<string> {
    return await this.bridge.eval<string>(
      script(
        `const d=${DRAWER};return d?(d.innerText||'').replace(/\\s+/g,' ').slice(0,160):'抽屉不存在';`,
      ),
    );
  }

  /**
   * 判定一个销售属性的取值形态。
   *
   * 实测（沐浴桶/沐浴盆类目的「适用体重」）：区间型属性的 `[规格]` 框只是展开触发器，
   * 真实输入是展开后的两个「请输入数量」框 + 一个单位下拉（kg）。
   * 往触发框里写自由文本永远不生效，所以要先分型再决定报错文案。
   */
  private async detectValueInputKind(wrapExpr: string): Promise<'text' | 'range' | 'unknown'> {
    const raw = await this.bridge.eval<string>(
      script(
        `const w=${wrapExpr};if(!w)return 'unknown';` +
          `const inputs=[...w.querySelectorAll('input')].filter(shown);` +
          `if(inputs.filter(e=>(e.placeholder||'').includes('请输入数量')).length>=2)return 'range';` +
          `const units=[...w.querySelectorAll('.next-select-trigger')].filter(shown).map(e=>(e.innerText||'').trim());` +
          `if(units.some(t=>/^(kg|g|斤|cm|mm|m|ml|L)$/.test(t)))return 'range';` +
          `const text=inputs.filter(e=>!['checkbox','radio','file','hidden'].includes(e.type)&&!(e.placeholder||'').startsWith('备注'));` +
          `return text.length?'text':'unknown';`,
      ),
    );
    return raw === 'range' || raw === 'text' ? raw : 'unknown';
  }

  /** 读一个 sell-field 文本字段的当前值（可见实例）。 */
  private async readFieldValue(fieldId: string): Promise<string> {
    return await this.bridge.eval<string>(
      script(
        `const root=document.getElementById('sell-field-${fieldId}');if(!root)return '';` +
          `const e=[...root.querySelectorAll('input,textarea')].find(x=>shown(x)&&!['checkbox','radio','file','hidden'].includes(x.type));` +
          `return e?e.value:'';`,
      ),
    );
  }

  /** 读一段页面文本片段里的数字（片段在页面取、解析在 Node 侧做，避开多层转义）。 */
  private async readSnippetNumber(snippet: string): Promise<number> {
    const raw = await this.bridge.eval<string>(script(`return ${snippet};`));
    const parsed = Number.parseInt(String(raw ?? '').trim(), 10);
    return Number.isFinite(parsed) ? parsed : -1;
  }

  /** 等某段页面文本里的数字达到期望值。 */
  private async waitForSnippetNumber(snippet: string, expected: number, timeout: number) {
    const deadline = Date.now() + timeout;
    for (;;) {
      if ((await this.readSnippetNumber(snippet)) >= expected) return true;
      if (Date.now() > deadline) return false;
      await delay(200);
    }
  }

  /**
   * 规格值输入框专用输入：聚焦 → CDP insertText → Tab。
   *
   * 不用 `bridge.fill(…, 'keyboard')`：那套事务式输入在抽屉里会失败
   * （实测报 `e.setAttribute is not a function`）。这里用的是受控探针里
   * 逐步验证过的路径，写入后由调用方回读计数确认已提交。
   */
  private async typeRaw(selector: string, value: string) {
    await this.focusEmulation();
    const focused = await this.bridge.eval<boolean>(
      script(
        `const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;` +
          `e.scrollIntoView({block:'center'});e.focus();` +
          `if(typeof e.setSelectionRange==='function')e.setSelectionRange(0,e.value.length);` +
          `return document.activeElement===e;`,
      ),
    );
    if (!focused)
      throw new ExecutionError('form_changed', '规格值输入框无法聚焦', 'inspect_form', true);
    await this.bridge.call('cdp', { method: 'Input.insertText', params: { text: value } });
    await delay(300);
    for (const type of ['keyDown', 'keyUp'])
      await this.bridge.call('cdp', {
        method: 'Input.dispatchKeyEvent',
        params: { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
      });
    await delay(300);
  }

  /** 逐行填 SKU 表的价格与数量（td2=价格、td3=数量）。 */
  private async fillSkuRows(rows: TaobaoSkuRow[]) {
    // 必须按单元格类名定位价格/数量列，不能按下标：表格前面有几个规格列取决于维度数
    // （单维度时价格是第 3 个 td，双维度时被挤到第 4 个）。实测结构：
    // [规格…, td.sell-sku-cell-money, td.sell-sku-cell-number]。
    const cell = (row: number, column: 'money' | 'number' | 'outerId') =>
      script(
        `const tr=[...document.querySelectorAll('#sell-field-sku table tbody tr')][${row}];` +
          `const e=tr?.querySelector('td.sell-sku-cell-${column} input');` +
          `if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
      );
    for (const [index, row] of rows.entries()) {
      await this.typeRaw(await this.markVisible(cell(index, 'money')), row.price);
      await this.typeRaw(await this.markVisible(cell(index, 'number')), row.quantity);
      if (row.code) {
        const attr = `data-tb-sku-code-${index}`;
        const codeSelector = await this.bridge.eval<string>(
          cell(index, 'outerId').replace(/__ATTR__/g, attr),
        );
        if (codeSelector) await this.typeRaw(codeSelector, row.code);
      }
    }
  }

  /**
   * 选中品牌。该类目通常只有一个授权品牌，但选择动作偶发不生效
   * （页面重渲染会把已选值清掉），所以必须「写后回读 + 重试」。
   */
  private async selectBrand(): Promise<string> {
    const trigger = `[...document.querySelectorAll('#struct-p-20000 .next-select-trigger')].find(shown)`;
    const triggerValue = script(`const e=${trigger};return e?(e.innerText||'').trim():'';`);
    const picked = (value: string) => Boolean(value) && value !== '请选择';
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (picked(await this.bridge.eval<string>(triggerValue)))
        return await this.bridge.eval<string>(triggerValue);
      try {
        await this.clickUntil(
          script(
            `const e=${trigger};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
          ),
          `(() => {const t=${trigger};return !!t&&t.getAttribute('aria-expanded')==='true';})()`,
          '品牌下拉展开',
        );
        await this.waitFor(
          `[...document.querySelectorAll('.options-item')].some(shown)`,
          8000,
          '品牌选项',
        );
        await this.clickOnce(
          `[...document.querySelectorAll('.options-item')].filter(e=>shown(e))[0]`,
          '选择品牌',
        );
        await this.waitFor(
          `(() => {const t=${trigger};return !!t&&(t.innerText||'').trim()&&(t.innerText||'').trim()!=='请选择';})()`,
          8000,
          '品牌写入',
        );
        return await this.bridge.eval<string>(triggerValue);
      } catch (error) {
        if (attempt === 3) throw error;
        await delay(400);
      }
    }
    throw new ExecutionError(
      'form_changed',
      '品牌未能选中，请人工确认该类目的授权品牌',
      'inspect_form',
    );
  }

  /**
   * 运费承担：按文案选中「卖家承担」或「买家承担」。
   * 这一组单选只在勾选「邮寄」后才渲染，所以不用固定下标，避免依赖选项顺序。
   */
  private async pickFreightBearer(
    bearer: string,
    fieldId = 'tmExtractWay',
  ): Promise<{ picked: boolean }> {
    const wanted = bearer === '买家承担' ? '买家承担' : '卖家承担';
    const label = (text: string) =>
      `[...document.querySelectorAll('#sell-field-${fieldId} label')].filter(shown).find(x=>(x.innerText||'').trim().startsWith(${JSON.stringify(text)}))`;
    const target = label(wanted);
    const checked = `(() => {const l=${target};const b=l&&l.querySelector('input');return !!(b&&(b.checked||b.type==='radio'));})()`;
    // 已经在目标状态就直接过（后台默认就是卖家承担）。
    if ((await this.bridge.eval<boolean>(script(`return ${checked};`))) === true)
      return { picked: true };
    try {
      await this.clickUntil(
        script(
          `const e=${target};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
        ),
        `(() => {const l=${target};if(!l)return false;const b=l.querySelector('input');if(!b)return false;return b.checked||document.querySelectorAll('#sell-field-${fieldId} input:checked').length>0;})()`,
        `运费承担=${wanted}`,
      );
      return { picked: true };
    } catch (error) {
      if (error instanceof ExecutionError && error.code === 'form_changed')
        return { picked: false };
      throw error;
    }
  }

  /** 按后台单选顺序勾选一个 radio 组（上架时间 / 发货时间）。 */
  private async pickRadioByLabel(fieldId: string, label: string, index: Record<string, number>) {
    const position = index[label];
    const radio = `[...document.querySelectorAll('#sell-field-${fieldId} input[type=radio]')][${position}]`;
    await this.clickUntil(
      script(
        `const e=${radio};if(!e)return '';const l=e.closest('label')||e;l.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
      ),
      `(() => {const r=${radio};return !!r&&r.checked;})()`,
      `${fieldId}=${label}`,
    );
  }

  /** 发货地：大陆及港澳台 → 单一发货地 → 省 → 市（少一级都会报「必填项未填」）。 */
  private async selectShippingOrigin(province: string, city: string) {
    await this.clickUntil(
      script(
        `const e=[...document.querySelectorAll('#sell-field-location label')].filter(shown).find(x=>(x.innerText||'').trim()==='单一发货地');if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
      ),
      `[...document.querySelectorAll('#sell-field-location .next-select-trigger')].some(shown)`,
      '单一发货地',
    );
    const trigger = `[...document.querySelectorAll('#sell-field-location .next-select-trigger')].find(shown)`;
    await this.clickUntil(
      script(
        `const e=${trigger};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
      ),
      `(() => {const t=${trigger};return !!t&&t.getAttribute('aria-expanded')==='true';})()`,
      '发货地下拉展开',
    );
    for (const name of [province, city]) {
      const option = `[...document.querySelectorAll('li,[role=option],.options-item')].filter(e=>shown(e)&&(e.innerText||'').trim()===${JSON.stringify(name)}).pop()`;
      await this.waitFor(`!!(${option})`, 8000, `发货地选项 ${name} 未出现`);
      await this.realClick(
        await this.markVisible(
          script(
            `const e=${option};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
          ),
        ),
      );
      await delay(300);
    }
    await this.waitFor(
      `[...document.querySelectorAll('#sell-field-location .next-select-trigger')].some(e=>shown(e)&&(e.innerText||'').includes(${JSON.stringify(city)}))`,
      10000,
      '发货地未写入',
    );
  }

  /** 单个按钮/元素点击（先 el.click()，失败再真实鼠标）。 */
  private async clickOnce(expr: string, label: string) {
    const selector = await this.markVisible(
      script(`const e=${expr};if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`),
    );
    try {
      await this.bridge.call('click', { selector });
    } catch {
      await this.realClick(selector);
      return;
    }
    await delay(200);
    void label;
  }
}

/** 上传控件的选择器：AI 发品页只有一个接受图片的多选 file input。 */
export const TAOBAO_IMAGE_UPLOAD_SELECTOR =
  'input[type=file][accept="image/jpg, image/bmp, image/png, image/jpeg"]';

const markInputScript = (fieldId: string) => TB_MARK_TEXT_INPUT(fieldId, '__ATTR__');

const markCodeScript = () =>
  script(
    `const e=[...document.querySelectorAll('input[name="p-13021751"]')].find(shown);if(!e)return '';e.setAttribute('__ATTR__','1');return '[__ATTR__]';`,
  );

/** 类目属性字段清单：id / 标签 / 当前值 / 是否为下拉控件。 */
export const TB_CATEGORY_ATTRIBUTE_FIELDS = script(
  `const text=e=>(e.innerText||e.textContent||'').replace(/\\s+/g,' ').trim();const out=[];` +
    `for(const root of document.querySelectorAll('[id^="sell-field-p-"]')){if(!shown(root))continue;` +
    `const label=text(root.querySelector('.sell-component-info-wrapper-label')||{});if(!label)continue;` +
    `const trigger=[...root.querySelectorAll('.next-select-trigger')].filter(shown).pop();` +
    `const input=[...root.querySelectorAll('input,textarea')].find(e=>shown(e)&&!['checkbox','radio','file','hidden'].includes(e.type));` +
    `out.push({id:root.id.replace('sell-field-',''),label,value:trigger?text(trigger):(input?input.value:''),hasSelect:!!trigger});}` +
    `return out;`,
);

/** 读取当前已展开下拉浮层中的所有可见可选项文本（最多 60 项）。 */
export const TB_VISIBLE_DROPDOWN_OPTIONS = script(
  `const out=[];const seen=new Set();` +
    `for(const e of document.querySelectorAll('.options-item')){if(!shown(e))continue;` +
    `const v=(e.getAttribute('title')||(e.innerText||'').trim()).replace(/\\s+/g,' ').trim();` +
    `if(v&&!seen.has(v)){seen.add(v);out.push(v);if(out.length>=60)break;}}return out;`,
);
