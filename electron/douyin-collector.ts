import fs from 'node:fs/promises';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { imageSize } from 'image-size';
import type { Asset, CollectionState, Product, ProductAttribute, Shop, ShopGoods } from '../src/types';
import { newProduct } from '../src/domain';
import { exportProductWorkbook } from './workbook-export';
import { BrowserBridge } from './browser-bridge';
import { ExecutionError } from './execution';

const ORIGIN = 'https://fxg.jinritemai.com';
const LIST = `${ORIGIN}/ffa/g/list`;

/** 抖店商品列表页：表头在 thead 里，行文本形如「标题 ID：3768611606653698089 现货模式」。 */
export function readSaleRows() {
  const text = (el: Element | null) => (el ? ((el as HTMLElement).innerText || '').trim().replace(/\s+/g, ' ') : '');
  const table = [...document.querySelectorAll('table')].find((t) => /商品信息/.test(text(t.querySelector('thead') || t)));
  if (!table) return JSON.stringify({ ready: false, rows: [], total: 0, hasNext: false, page: '' });
  const rows = [...table.querySelectorAll('tbody tr')].map((tr) => {
    const cells = [...tr.querySelectorAll('td')].map((td) => text(td));
    const info = cells[1] || '';
    return {
      productId: (info.match(/ID[：:]\s*(\d{8,})/) || [])[1] || '',
      title: info.split(/\s*ID[：:]/)[0].trim(),
      price: cells[2] || '',
      stock: cells[3] || '',
      sales: (cells[4] || '').replace(/\s.*$/, ''),
      quality: cells[5] || '',
      listedAt: cells[6] || '',
      status: /售卖中|在售/.test(info) || /售卖中/.test(cells[6] || '') ? '在售' : /已下架|仓库中/.test(info) ? '已下架' : '',
    };
  }).filter((row) => row.productId || row.title);
  const body = document.body.innerText || '';
  const total = Number((body.match(/共\s*(\d+)\s*(?:件|条)/) || [])[1] || 0);
  // 分页是 antd 风格：末页由「下一页」被禁用标记，页码列表只是窗口（可能只显示到 4，实际还有第 5 页）。
  const items = [...document.querySelectorAll('.ecom-g-pagination-item')].filter((el) => /^\d+$/.test(text(el)));
  const numbers = items.map((el) => Number(text(el))).filter((n) => Number.isFinite(n));
  const active = Number(text(document.querySelector('.ecom-g-pagination-item-active')) || 0);
  const next = document.querySelector('.ecom-g-pagination-next');
  const nextDisabled =
    !!next &&
    (next.className.includes('disabled') || next.getAttribute('aria-disabled') === 'true');
  const hasNext = !!next && !nextDisabled;
  return JSON.stringify({ ready: true, rows, total, hasNext, page: location.href, active, pages: numbers });
}

/** 翻到下一页；返回是否真的点了（末页返回 false）。 */
export function nextSalePage() {
  const text = (el: Element | null) => (el ? ((el as HTMLElement).innerText || '').trim() : '');
  const next = document.querySelector<HTMLElement>('.ecom-g-pagination-next');
  if (!next) return false;
  if (next.className.includes('disabled') || next.getAttribute('aria-disabled') === 'true') return false;
  const link = next.querySelector<HTMLElement>('button, a, .ecom-g-pagination-item-link') || next;
  link.click();
  void text;
  return true;
}

/** 当前页码，用来确认翻页真的生效了。 */
export function salePageNumber() {
  return String(document.querySelector('.ecom-g-pagination-item-active')?.textContent || '').trim();
}

/** 后台商品详情：一次拿全标题、价格、库存、类目、图片、规格与编码。 */
export function previewDetail(productId: string) {
  return fetch(`/product/tproduct/previewDetail?product_id=${productId}`, { credentials: 'include' })
    .then((res) => res.json())
    .then((json) => JSON.stringify(json?.data || null))
    .catch(() => 'null');
}

/**
 * 商品的可编辑 schema（带 product_id 时后台会把已填的类目属性回填到
 * `model.category_properties.value`：`{ 属性id: [{ value_id, value_name }] }`）。
 * 详情接口 previewDetail 里没有任何属性值，属性只能从这里取。
 */
export function fetchProductSchema(productId: string) {
  return fetch(`/product/tproduct/getSchema?product_id=${productId}&appid=1`, { credentials: 'include' })
    .then((res) => res.json())
    .then((json) => JSON.stringify(json?.data || null))
    .catch(() => 'null');
}

/**
 * 后台在售商品列表接口（页面上下文里发，site 会自动补签名头）。
 * 参数名必须是 `pageSize`（小写下划线写法的 `page_size` 会被判成 500「商品查询失败」）。
 */
export function fetchProductPage(page: number, size: number) {
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(size),
    draft_status: '0',
    pick_up_method: '-1',
    tab: 'onSale',
    business_type: '4',
    is_online: '1',
    check_status: '3',
    status: '0',
    order_field: 'audit_time',
    sort: 'desc',
    appid: '1',
  });
  return fetch(`/product/tproduct/list?${query.toString()}`, { credentials: 'include' })
    .then((res) => res.json())
    .then((json) => {
      const rows = Array.isArray(json?.data) ? json.data : [];
      return JSON.stringify({
        code: Number(json?.code ?? -1),
        st: Number(json?.st ?? -1),
        msg: String(json?.msg || ''),
        total: Number(json?.total ?? 0),
        rows: rows.map((row: Record<string, unknown>) => ({
          productId: String(row.product_id || ''),
          title: String(row.name || ''),
          priceCents: Number(row.discount_price ?? 0) || 0,
          lowCents: Number(row.price_lower ?? 0) || 0,
          highCents: Number(row.price_higher ?? 0) || 0,
          sellNum: Number(row.sell_num ?? 0) || 0,
          image: String(row.img || ''),
          outProductId: String(row.out_product_id || ''),
          firstCid: String(row.first_cid || ''),
        })),
      });
    })
    .catch((err) => JSON.stringify({ code: -1, msg: String(err), total: 0, rows: [] }));
}

/** 探店铺编号：用同一套列表接口只取 1 条，`data[0].shop_id` 就是当前登录店铺的编号。 */
export function probeShopInfo() {
  const query = new URLSearchParams({
    page: '0',
    pageSize: '1',
    tab: 'onSale',
    business_type: '4',
    is_online: '1',
    check_status: '3',
    status: '0',
    appid: '1',
  });
  return fetch(`/product/tproduct/list?${query.toString()}`, { credentials: 'include' })
    .then((res) => res.json())
    .then((json) =>
      JSON.stringify({
        code: Number(json?.code ?? -1),
        total: Number(json?.total ?? 0),
        shopId: String((Array.isArray(json?.data) && json.data[0]?.shop_id) || ''),
      }),
    )
    .catch((err) => JSON.stringify({ code: -1, total: 0, shopId: '', msg: String(err) }));
}

type Cell = string | number;
const esc = (value: Cell) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const columnName = (index: number) => {
  let name = '';
  let n = index;
  while (n >= 0) {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  }
  return name;
};

/** 极简 xlsx：内联字符串，够 Excel/WPS 直接打开，不引入模板。 */
export async function writeWorkbook(sheets: { name: string; rows: Cell[][]; widths?: number[] }[], destination: string) {
  const zip = new JSZip();
  const safe = (name: string) => name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 30) || 'Sheet';
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join('')}</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((sheet, i) => `<sheet name="${esc(safe(sheet.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets></workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join('')}</Relationships>`,
  );
  sheets.forEach((sheet, index) => {
    const cols = (sheet.widths || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const rows = sheet.rows
      .map((row, r) => {
        const cells = row
          .map((value, c) => {
            const ref = `${columnName(c)}${r + 1}`;
            // 超过 15 位的数字（商品编号这类）用 double 存会丢精度，一律按文本写。
            const numeric = typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e15;
            return numeric
              ? `<c r="${ref}"><v>${value}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(value ?? '')}</t></is></c>`;
          })
          .join('');
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join('');
    zip.file(
      `xl/worksheets/sheet${index + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`,
    );
  });
  await fs.writeFile(destination, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

type Detail = Record<string, unknown> & {
  name?: string;
  product_id?: string | number;
  discount_price?: number;
  market_price?: number;
  single_sku_stock?: number;
  total_buy_num?: number;
  img?: string;
  pic?: { url?: string }[];
  category_detail?: Record<string, unknown>;
  spec_prices?: { stock_num?: number; price?: number; code?: string; spec_detail_ids?: string[] }[];
  spec_detail?: { specs?: { name?: string; values?: { id?: string | number; name?: string }[] }[] };
  /** 商品权益：到店安装在 privilege#store_installation 里（selected + option_id） */
  privilege_service?: Record<string, unknown>;
};

/** 每个商品最多下载几张图：主图 + 详情图，够看就行，别把磁盘塞满。 */
const IMAGE_LIMIT = 12;
const IMAGE_MAX_BYTES = 12 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 20_000;
const IMAGE_REDIRECT_LIMIT = 3;

/** 只允许这几家图床：详情里的图片地址来自后台接口，不能让它带着主进程去访问别的地方。 */
export const IMAGE_HOSTS = ['ecombdimg.com', 'douyinpic.com', 'byteimg.com', 'pddpic.com'];

/** 图片地址校验：必须 https、必须落在允许的图床域名（含子域）。 */
export function isAllowedImageUrl(value: unknown): boolean {
  const url = imageUrlOf(value);
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return IMAGE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** 从 URL / Content-Type 判断图片后缀，避免把 webp 存成 .jpg 打不开。 */
export function imageExtension(url: string, contentType = '') {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (type === 'image/png') return 'png';
  if (type === 'image/webp') return 'webp';
  if (type === 'image/gif') return 'gif';
  if (type === 'image/jpeg' || type === 'image/jpg') return 'jpg';
  const match = /\.(png|jpe?g|webp|gif)(?:\?|#|$)/i.exec(url);
  return match ? match[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

/** 抖店图片地址有 // 开头的协议相对写法，补成 https 才能直接下载。 */
export function imageUrlOf(value: unknown): string {  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (raw.startsWith('//')) return `https:${raw}`;
  return /^https?:\/\//i.test(raw) ? raw : '';
}

const cents = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? (n / 100).toFixed(2) : '';
};

/** 导出文件名里不能出现的字符换成短横线；空标题兜一个名字。 */
const safeName = (name: string) =>
  name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 60) || '未命名商品';

/**
 * 从规格/标题文案里取轮辋直径：「225/45R17」「175/60R15 84H」→「17英寸」「15英寸」。
 * 抖店详情接口不返回属性值，但轮胎规格文案里一定带这个数字。
 */
export function rimOf(text: string): string {
  const matched = String(text || '').match(/(?:\d{3}\/\d{2}\s*R|\bR\s*)(\d{2})(?:\.5)?(?![0-9])/i);
  if (!matched) return '';
  const inch = Number(matched[1]);
  return inch >= 10 && inch <= 26 ? `${inch}英寸` : '';
}

/**
 * 单个 SKU 的轮辋直径：多规格时只能用这条 SKU 自己的文案，
 * 回退标题会把不同规格写成同一个值（导回去就是错属性）。
 */
export function rimForSku(label: string, title: string, multiSku: boolean): string {
  const own = rimOf(label);
  if (own) return own;
  return multiSku ? '' : rimOf(title);
}

/**
 * 抖店模板的属性区只有固定行数（当前模板 24 行），多出来的属性写出去会盖住下面的说明，
 * 所以先按「重要属性在前」排序再截断，宁可少写也不写乱。
 */
export const ATTRIBUTE_LIMIT = 24;

/**
 * 从 `getSchema` 的 `data` 里摊出「属性名 → 已填值」。
 * 属性值在 `model.category_properties.value`（按属性 id 索引），属性名在 `items[].label`，
 * 「重要属性 / 其他属性」在 `items[].additions.prop_group.code`（important / other）。
 */
export function attributesFromSchema(data: unknown): { name: string; value: string; required: boolean }[] {
  const model = (data as { model?: Record<string, unknown> } | null)?.model;
  const properties = (model?.category_properties || null) as
    | { items?: unknown[]; value?: Record<string, unknown> }
    | null;
  const items = Array.isArray(properties?.items) ? properties?.items ?? [] : [];
  const values = (properties?.value || {}) as Record<string, unknown>;
  // 同一个属性名在 schema 里可能出现多次（不同 id 的历史字段），导回去只认一行，
  // 所以按名字去重：先到先占，后来的只有在前面没值时补值。
  const byName = new Map<string, { name: string; value: string; important: boolean; required: boolean }>();
  for (const raw of items) {
    const item = (raw || {}) as {
      id?: unknown;
      label?: unknown;
      required?: unknown;
      additions?: { prop_group?: { code?: unknown } };
    };
    const id = String(item.id ?? '').trim();
    const name = String(item.label ?? '').trim();
    if (!id || !name) continue;
    const picked = Array.isArray(values[id]) ? (values[id] as { value_name?: unknown }[]) : [];
    const value = picked
      .map((one) => String(one?.value_name ?? '').trim())
      .filter(Boolean)
      .join('、');
    if (!value) continue;
    const important = String(item.additions?.prop_group?.code ?? '') === 'important';
    const required = Boolean(item.required);
    const existing = byName.get(name);
    if (!existing) {
      byName.set(name, { name, value, important, required });
      continue;
    }
    if (!existing.value) byName.set(name, { ...existing, value });
    if (important) existing.important = true;
    if (required) existing.required = true;
  }
  const rows = [...byName.values()];
  rows.sort((a, b) => Number(b.important) - Number(a.important));
  return rows.slice(0, ATTRIBUTE_LIMIT).map((row) => ({
    name: row.name,
    value: row.value,
    required: row.required,
  }));
}

export class DouyinCollector {
  state: CollectionState = {
    shopId: '',
    shopName: '',
    status: 'idle',
    message: '',
    goods: [],
    completeList: false,
    completed: 0,
    total: 0,
  };
  private controller?: AbortController;
  private bridge = new BrowserBridge(`${ORIGIN}/ffa/g/list`);
  private shop?: Shop;
  private lastShop?: Shop;
  private catalogue: ShopGoods[] = [];
  get busy() {
    return !!this.controller;
  }
  constructor(
    private cacheDirectory: string,
    private templatePath: string,
    private decrypt: (shop: Shop) => Promise<string>,
    private emit: (state: CollectionState) => void,
    private validShop: (shop: Shop) => boolean,
  ) {}
  private update(patch: Partial<CollectionState>) {
    this.state = { ...this.state, ...patch };
    this.emit(this.state);
  }
  /** 采集过程写文件日志：别人机器上卡住时，这段日志能直接说明卡在哪一步。 */
  private log(message: string) {
    const line = `${new Date().toISOString()} ${message}\n`;
    try {
      mkdirSync(this.cacheDirectory, { recursive: true });
      appendFileSync(path.join(this.cacheDirectory, 'collection.log'), line);
    } catch {
      /* 日志写不进去不影响采集 */
    }
  }
  /**
   * 每一步都必须有上限：卡住不动的界面比报错更难排查。
   * 超时后抛带动作指引的错误，并把原因写进日志。
   */
  private async withTimeout<T>(
    label: string,
    timeoutMs: number,
    hint: string,
    work: () => Promise<T>,
  ): Promise<T> {
    this.log(`开始 ${label}`);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.log(`${label} 超时 ${timeoutMs}ms`);
        reject(new ExecutionError('browser_unavailable', hint, 'retry'));
      }, timeoutMs);
    });
    try {
      // 超时后这次 work 还会继续跑一会儿；先挂一个空的 catch，
      // 否则它晚点失败会变成未处理的 rejection，把主进程一起带走。
      const running = work();
      running.catch(() => undefined);
      const value = await Promise.race([running, timeout]);
      this.log(`完成 ${label}`);
      return value;
    } catch (error) {
      this.log(`${label} 失败：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  private guard() {
    if (this.controller?.signal.aborted) throw Error('已停止采集');
    if (this.shop && !this.validShop(this.shop)) throw Error('店铺资料已修改，请重新选择店铺');
  }
  cancel() {
    this.controller?.abort();
    if (this.busy) this.update({ message: '正在停止，已读完的商品会保留' });
  }
  private begin() {
    if (this.busy) throw Error('正在读取店铺，请等待当前操作结束');
    this.controller = new AbortController();
  }
  /** 读当前浏览器停在哪个店铺（拿不到返回空串）。 */
  private async probeShopId(): Promise<string> {
    try {
      const raw = await this.bridge.eval<string>(`(${probeShopInfo.toString()})()`, 20000);
      const parsed = JSON.parse(raw) as { shopId?: string };
      return String(parsed?.shopId || '').trim();
    } catch {
      return '';
    }
  }
  /**
   * 确认浏览器停在这家店的后台。
   * 判据优先用店铺编号（和上架侧一致），拿不到编号才退回店名，
   * 未绑定时直接停手，避免把 A 店的商品写进 B 店的资料。
   */
  private async ensureShop() {
    const shop = this.shop ?? this.lastShop;
    if (!shop) throw Error('请先读取一次在售商品，再导出');
    const seenId = await this.probeShopId();
    const bound = String(shop.douyinShopId || '').trim();
    if (!bound) {
      if (seenId)
        throw Error(
          `这家店还没绑定后台编号（后台现在是 ${seenId}）。请先在店铺管理点「核对登录」完成绑定，再采集，避免串店。`,
        );
    } else if (seenId && seenId !== bound) {
      throw Error(
        `浏览器现在停在店铺编号 ${seenId}，而任务要处理的是 ${bound}（${shop.name}）。请先切回这家店再采集。`,
      );
    }
    if (seenId) return;
    const seen = await this.bridge.eval<string>(
      `(() => { const el = document.querySelector('[class*=headerShopName] [class*=userName]') || document.querySelector('[class*=headerShopName]'); return (el && el.textContent || '').trim(); })()`,
    );
    if (seen && !seen.includes(shop.name.replace(/官方旗舰店$|旗舰店$|专营店$|专卖店$|企业店$/g, '')) && !shop.name.includes(seen))
      throw Error(`浏览器现在停在「${seen}」，请先切到「${shop.name}」再采集（店铺管理里点绑定，或直接在后台左上角切换店铺）`);
  }
  private async openList() {
    await this.bridge.navigate(LIST);
    let ready = false;
    try {
      ready = await this.bridge.wait(
        async () => {
          this.guard();
          const raw = JSON.parse(await this.bridge.eval<string>(`(${readSaleRows.toString()})()`, 8000)) as { ready: boolean };
          return raw.ready ? true : null;
        },
        20000,
        '商店列表页没有加载出商品表格',
      );
    } catch {
      ready = false;
    }
    if (ready) return;
    // 微应用没挂起来时，点左侧「商品管理」让它自己加载。
    this.update({ message: '正在打开商品管理' });
    await this.bridge.eval<boolean>(
      `(() => { const hit = [...document.querySelectorAll('a,div,span,li')].find((el) => (el.textContent || '').trim() === '商品管理' && el.getBoundingClientRect().width > 20); if (!hit) return false; hit.click(); return true; })()`,
    );
    await this.bridge.wait(
      async () => {
        this.guard();
        const raw = JSON.parse(await this.bridge.eval<string>(`(${readSaleRows.toString()})()`, 8000)) as { ready: boolean };
        return raw.ready ? true : null;
      },
      25000,
      '点了「商品管理」仍未出现商品列表，请确认这家店已登录且能打开商品管理页',
    );
  }
  private async apiList(): Promise<{ total: number; complete: boolean; reason: string } | null> {
    const seen = new Map<string, ShopGoods>();
    let total = 0;
    let worked = false;
    let complete = false;
    let reason = '';
    for (let page = 0; page < 200; page++) {
      this.guard();
      const raw = await this.bridge.eval<string>(`(${fetchProductPage.toString()})(${page}, 20)`, 25000);
      let parsed:
        | {
            code: number;
            msg: string;
            total: number;
            rows: {
              productId: string;
              title: string;
              priceCents: number;
              lowCents: number;
              highCents: number;
              sellNum: number;
              outProductId: string;
              image: string;
            }[];
          }
        | null = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.code !== 0) {
        if (page === 0) return null;
        reason = `第 ${page + 1} 页读取失败${parsed?.msg ? `（${parsed.msg}）` : ''}`;
        break;
      }
      worked = true;
      total = parsed.total || total;
      let fresh = 0;
      for (const row of parsed.rows) {
        if (!row.productId || seen.has(row.productId)) continue;
        fresh++;
        const price =
          cents(row.priceCents) ||
          [cents(row.lowCents), cents(row.highCents)].filter(Boolean).join(' ~ ');
        seen.set(row.productId, {
          goodsId: row.productId,
          title: row.title,
          thumbnail: imageUrlOf(row.image),
          price,
          status: undefined,
        });
      }
      this.catalogue = [...seen.values()];
      this.update({
        goods: this.catalogue.slice(),
        total: total || this.catalogue.length,
        completed: this.catalogue.length,
        message: `已读取 ${this.catalogue.length} 件在售商品`,
      });
      if (!fresh) {
        reason = `第 ${page + 1} 页没有新商品`;
        break;
      }
      if (!parsed.rows.length || (total && this.catalogue.length >= total)) {
        complete = true;
        break;
      }
      if (page === 199) reason = '超过 200 页上限，后面还有商品没读';
    }
    return worked ? { total, complete, reason } : null;
  }
  async list(shop: Shop) {
    this.begin();
    this.shop = shop;
    this.lastShop = shop;
    this.catalogue = [];
    this.state = {
      shopId: shop.id,
      shopName: shop.name,
      status: 'listing',
      message: '正在连接浏览器',
      goods: [],
      completeList: false,
      completed: 0,
      total: 0,
    };
    this.emit(this.state);
    try {
      await this.withTimeout(
        'connect',
        25_000,
        '浏览器连接服务 25 秒没有响应。请先确认：①「设置 → 浏览器」里服务状态是「已连接」；②那个浏览器是平时登录抖店的那个（扩展装在哪个浏览器，就只认哪个）；③杀毒软件没有拦住 127.0.0.1:10086。修好后点「重新读取」。',
        () => this.bridge.connect(),
      );
      this.guard();
      this.update({ message: '已连上浏览器，正在核对店铺' });
      await this.withTimeout(
        'ensureShop',
        20_000,
        '浏览器连上了，但读不到抖店后台页面。请确认浏览器里已经登录抖店、并且当前标签页没有被关掉。',
        () => this.ensureShop(),
      );
      this.guard();
      this.update({ message: '正在打开商品管理' });
      await this.bridge.navigate(LIST);
      await this.bridge.wait(
        async () => {
          this.guard();
          const ok = await this.bridge.eval<boolean>(`location.origin === '${ORIGIN}'`, 8000);
          return ok ? true : null;
        },
        20000,
        '没有打开抖店后台，请确认这家店已经登录，并且浏览器停在抖店页面',
      );
      let complete = false;
      let reason = '';
      this.update({ message: '正在通过后台接口读取商品' });
      const api = await this.withTimeout(
        'apiList',
        120_000,
        '接口读取超过 2 分钟没有结束。多半是后台登录态失效（被踢回登录页）或网络卡住：请在浏览器里刷新抖店后台，确认还能打开发布页，再点「重新读取」。',
        () => this.apiList(),
      );
      if (api === null) {
        this.update({ message: '接口没返回商品，改用读取页面表格' });
        await this.openList();
        const seen = new Set<string>();
        let domComplete = false;
        let domReason = '';
        for (let page = 0; page < 100; page++) {
        this.guard();
        const raw = JSON.parse(await this.bridge.eval<string>(`(${readSaleRows.toString()})()`, 10000)) as {
          rows: { productId: string; title: string; price: string; stock: string; status: string }[];
          total: number;
          hasNext: boolean;
        };
        let fresh = 0;
        for (const row of raw.rows) {
          const id = row.productId || `${row.title}`;
          if (seen.has(id)) continue;
          seen.add(id);
          fresh++;
          this.catalogue.push({
            goodsId: row.productId,
            title: row.title,
            thumbnail: '',
            price: row.price,
            status: row.status === '在售' ? undefined : 'stopped',
          });
        }
        this.update({
          goods: this.catalogue.slice(),
          total: raw.total || this.catalogue.length,
          completed: this.catalogue.length,
          message: `已读取 ${this.catalogue.length} 件在售商品`,
        });
        if (!raw.hasNext) {
          domComplete = true;
          break;
        }
        if (!fresh) {
          domReason = `第 ${page + 1} 页没有新商品`;
          break;
        }
        this.update({ message: `正在翻第 ${page + 2} 页` });
        const before = await this.bridge.eval<string>(`(${salePageNumber.toString()})()`);
        const turned = await this.bridge.eval<boolean>(`(${nextSalePage.toString()})()`);
        if (!turned) {
          domReason = `第 ${page + 1} 页点不动下一页`;
          break;
        }
        await this.bridge.wait(
          async () => {
            this.guard();
            const now = await this.bridge.eval<string>(`(${salePageNumber.toString()})()`);
            return now && now !== before ? true : null;
          },
          15000,
          '点了下一页但页码没有变化，采集停在这一页',
        );
        }
        complete = domComplete;
        reason = domReason;
      } else {
        complete = api.complete;
        reason = api.reason;
      }
      const expected = this.state.total || this.catalogue.length;
      this.update({
        status: 'ready',
        completeList: complete,
        message: complete
          ? `共 ${this.catalogue.length} 件在售商品，勾选后导出`
          : `已读取 ${this.catalogue.length} / ${expected} 件，没读全：${reason || '未知原因'}。可以导出已读到的部分`,
      });
      return this.state;
    } catch (error) {
      // 失败必须落进 state：只 throw 的话界面还停在「读取中」，看起来像永远在跑。
      const message = error instanceof Error ? error.message : String(error);
      this.log(`采集失败：${message}`);
      this.update({ status: 'error', message });
      throw error;
    } finally {
      this.controller = undefined;
      this.shop = undefined;
    }
  }
  /**
   * 真正把图拉下来：只认白名单域名、自己跟重定向（每一跳都重新校验）、
   * 边读边算字节数，超过上限立刻中断，别让一个坏地址把内存吃满。
   */
  private async downloadImage(target: string): Promise<Buffer | null> {
    const parent = this.controller;
    let current = target;
    for (let hop = 0; hop <= IMAGE_REDIRECT_LIMIT; hop++) {
      if (!isAllowedImageUrl(current)) return null;
      const local = new AbortController();
      const timer = setTimeout(() => local.abort(), IMAGE_TIMEOUT_MS);
      const relay = () => local.abort();
      parent?.signal.addEventListener('abort', relay, { once: true });
      try {
        const res = await fetch(current, {
          redirect: 'manual',
          signal: local.signal,
          headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get('location') || '';
          if (!location) return null;
          current = new URL(location, current).toString();
          continue;
        }
        if (!res.ok) return null;
        const type = (res.headers.get('content-type') || '').toLowerCase();
        if (type && !type.startsWith('image/')) return null;
        const declared = Number(res.headers.get('content-length') || 0);
        if (declared && declared > IMAGE_MAX_BYTES) return null;
        const reader = res.body?.getReader();
        if (!reader) return null;
        const chunks: Buffer[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          size += value.byteLength;
          if (size > IMAGE_MAX_BYTES) {
            await reader.cancel().catch(() => undefined);
            return null;
          }
          chunks.push(Buffer.from(value));
        }
        return size ? Buffer.concat(chunks) : null;
      } finally {
        clearTimeout(timer);
        parent?.signal.removeEventListener('abort', relay);
      }
    }
    return null;
  }
  /** 下载一张图并登记成可嵌进 Excel 的素材；失败返回 null，不毁整次导出。 */
  private async fetchAsset(url: string, name: string): Promise<Asset | null> {
    try {
      const target = imageUrlOf(url);
      if (!isAllowedImageUrl(target)) return null;
      const extension = imageExtension(target, '');
      if (extension !== 'png' && extension !== 'jpg') return null;
      const bytes = await this.downloadImage(target);
      if (!bytes || bytes.length > IMAGE_MAX_BYTES) return null;
      const id = createHash('sha256').update(bytes).digest('hex');
      await fs.mkdir(this.cacheDirectory, { recursive: true });
      const file = path.join(this.cacheDirectory, id);
      try {
        await fs.access(file);
      } catch {
        await fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
      }
      const size = imageSize(bytes);
      return {
        id,
        name,
        url: target,
        bytes: bytes.length,
        width: size.width ?? 0,
        height: size.height ?? 0,
        format: extension,
      };
    } catch {
      return null;
    }
  }
  /** 读这件商品已填的类目属性；失败只丢属性，不毁整件商品的导出。 */
  private async readAttributes(productId: string): Promise<ProductAttribute[]> {
    try {
      const raw = await this.bridge.eval<string>(
        `(${fetchProductSchema.toString()})(${JSON.stringify(productId)})`,
        25000,
      );
      return attributesFromSchema(raw ? JSON.parse(raw) : null);
    } catch {
      return [];
    }
  }
  /** 把抖店后台的商品详情摊成「商品资料模板」里的一份商品，导出后能直接再导入。 */
  private async toProduct(good: ShopGoods, detail: Detail): Promise<Product> {
    const productId = String(detail.product_id ?? good.goodsId);
    const category = detail.category_detail || {};
    const categoryPath = ['first_cname', 'second_cname', 'third_cname', 'fourth_cname']
      .map((key) => String(category[key] || ''))
      .filter(Boolean)
      .join(' > ');
    const product = newProduct(String(detail.out_product_id || productId), String(detail.name || good.title));
    product.source = `抖店采集：${this.state.shopName || this.shop?.name || ''}`;
    product.category = categoryPath;
    product.brand = String(detail.brand_name || '');
    product.attributes = await this.readAttributes(productId);
    // 模板「参考价（元）」对抖店就是后台看的划线价/市场价（market_price），
    // 不是实际售价；写成售价会和页面对不上。
    product.reference = cents(detail.market_price ?? detail.discount_price ?? 0);
    // 到店安装：后台存在 privilege_service 里，导出时把模板 option_id 写回
    // 「到店安装模板」那一格（导入端见到纯数字会当 templateId 用），同一家店可以原样还原；
    // 换店铺导入时各店模板不同，会走 services.missingTemplate 的兜底并在进度里写明。
    const privilege = (detail.privilege_service || {}) as Record<string, unknown>;
    const store = (privilege['privilege#store_installation'] || {}) as {
      selected?: boolean;
      option_id?: string | number;
    };
    const optionId = String(store.option_id ?? '').trim();
    if (store.selected !== false && /^\d{6,}$/.test(optionId))
      product.install = { delivery: 'store', template: optionId };
    // 主图排第一，其余取 pic；抖店模板 轮播图 5 格、详情图 20 格，多出来的按模板上限截断。
    const gallery = (detail.pic || [])
      .map((p) => imageUrlOf(p?.url))
      .filter((url): url is string => !!url);
    const first = imageUrlOf(detail.img);
    if (first && !gallery.includes(first)) gallery.unshift(first);
    const unique = [...new Set(gallery)].slice(0, 25);
    const mainNames: string[] = [];
    const detailNames: string[] = [];
    for (const [index, url] of unique.entries()) {
      const name = `${index < 5 ? 'main' : 'detail'}-${index}`;
      const asset = await this.fetchAsset(url, name);
      if (!asset) continue;
      product.images[name] = asset;
      (index < 5 ? mainNames : detailNames).push(name);
    }
    product.main = mainNames;
    product.detail = detailNames;
    const names = new Map<string, string>();
    const groupsOf = new Map<string, string>();
    for (const group of detail.spec_detail?.specs || [])
      for (const value of group.values || []) {
        names.set(String(value.id ?? ''), String(value.name ?? ''));
        groupsOf.set(String(value.id ?? ''), String(group.name ?? ''));
      }
    const prices = detail.spec_prices || [];
    if (prices.length > 100)
      throw Error(`这件商品有 ${prices.length} 个规格，超过模板一格一行的上限 100，请单独拆开处理`);
    const groups = detail.spec_detail?.specs || [];
    const single = groups.length === 1 ? groups[0] : undefined;
    product.skus = prices.map((price) => {
      const ids = (price.spec_detail_ids || []).map((id) => String(id));
      let options = ids.map((id) => ({ name: groupsOf.get(id) || '', value: names.get(id) || '' }));
      // 单规格商品后端常常不给 spec_detail_ids，用类目规格的唯一选项补上，
      // 免得导出成「默认 / 默认」这种看不出规格的行。
      if (!options.length && single && (single.values || []).length === 1)
        options = [
          { name: String(single.name || ''), value: String(single.values?.[0]?.name || '') },
        ];
      const label = options.map((o) => o.value).filter(Boolean).join(' / ') || '默认规格';
      const amount = cents(price.price ?? 0);
      return {
        spec: label,
        group: amount,
        single: amount,
        stock: String(Number(price.stock_num ?? 0) || 0),
        code: String(price.code || '').trim(),
        options,
        // 抖店后台「轮辋直径」是按属性提交的，详情接口不返回属性值，
        // 但规格文案里一定带（175/60R15），从文案解析出来导回模板。
        rim: rimForSku(label, product.title, prices.length > 1),
      };
    });
    if (!product.skus.length) product.skus = [{ spec: '默认规格', group: '', single: '', stock: '' }];
    return product;
  }
  /** 和拼多多、淘宝一致：一件商品一份含图模板，多件打成 ZIP，附导出结果.txt。 */
  async export(ids: string[], destination: string) {
    const picked = this.catalogue.filter((good) => ids.includes(good.goodsId));
    if (!picked.length) throw Error('没有选中的商品');
    this.begin();
    this.shop = this.lastShop;
    const shopName = this.state.shopName || this.shop?.name || '';
    this.update({ status: 'exporting', message: '正在读取商品详情', exportIds: ids });
    const archive = new JSZip();
    const report: string[] = [
      `来源店铺：${shopName}`,
      `导出时间：${new Date().toISOString()}`,
      '一件商品一份抖店商品资料模板，图片嵌在表格里，可以直接再导入本软件。',
    ];
    let single: Buffer | undefined;
    let success = 0;
    let firstError = '';
    let temporary = '';
    try {
      await this.bridge.connect();
      this.guard();
      await this.ensureShop();
      this.guard();
      await fs.mkdir(this.cacheDirectory, { recursive: true });
      for (const [index, good] of picked.entries()) {
        this.guard();
        this.update({
          message: `正在读取 ${index + 1}/${picked.length}：${good.title.slice(0, 18)}`,
          completed: index,
          total: picked.length,
        });
        try {
          const raw = await this.bridge.eval<string>(
            `(${previewDetail.toString()})(${JSON.stringify(good.goodsId)})`,
            20000,
          );
          const detail = raw ? (JSON.parse(raw) as Detail | null) : null;
          if (!detail) throw Error('读不到商品详情');
          this.guard();
          const product = await this.toProduct(good, detail);
          const bytes = await exportProductWorkbook(product, this.templatePath, this.cacheDirectory);
          success++;
          single = bytes;
          archive.file(`${good.goodsId}-${safeName(good.title)}.xlsx`, bytes);
          report.push(
            `${good.goodsId} ${good.title}：已生成含图 Excel（${product.skus.length} 个规格，${product.main.length + product.detail.length} 张图，${(product.attributes || []).length} 项类目属性）`,
          );
        } catch (error) {
          this.guard();
          firstError ||= (error as Error).message;
          report.push(`${good.goodsId} ${good.title}：失败，${(error as Error).message}`);
        }
        this.update({ completed: index + 1 });
      }
      if (!success) throw Error(`所选商品均未导出：${firstError || '请查看每件商品的失败原因'}`);
      archive.file('导出结果.txt', report.join('\r\n'));
      const bytes =
        picked.length === 1
          ? single!
          : await archive.generateAsync({
              type: 'nodebuffer',
              compression: 'DEFLATE',
              compressionOptions: { level: 1 },
            });
      await fs.mkdir(path.dirname(destination), { recursive: true });
      // 读详情/生成表格可能要几十秒，中途点了停止就别落盘了，免得留一份"看起来成功"的旧文件。
      this.guard();
      temporary = `${destination}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
      try {
        await fs.rename(temporary, destination);
      } catch (error) {
        // 目标文件被 Excel/杀软占用时 rename 会失败；必须说清楚，并保证不留半成品（finally 会删临时文件）。
        const code = (error as NodeJS.ErrnoException).code || '';
        const reason =
          code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
            ? '目标文件可能正被 Excel 或同步盘占用，关掉它再试'
            : (error as Error).message;
        throw Error(`写文件失败：${reason}（临时文件已清理，没有留下半成品）`);
      }
      temporary = '';
      this.update({
        status: 'done',
        message:
          picked.length === 1
            ? '已导出 1 件商品（含图 Excel）'
            : `已导出 ${success} 件商品（ZIP 内每件一份 Excel）`,
        outputPath: destination,
      });
      return this.state;
    } catch (error) {
      if (this.controller?.signal.aborted) this.update({ status: 'idle', message: '已停止导出，没有写文件' });
      throw error;
    } finally {
      if (temporary) await fs.rm(temporary, { force: true }).catch(() => undefined);
      this.controller = undefined;
      this.shop = undefined;
    }
  }
  /** 抖店采集只出 Excel，不进商品库，明确告诉调用方。 */
  async saveToLibrary() {
    throw Error('抖店的店铺商品采集目前只支持导出 Excel，暂不支持存入商品库');
  }
}
