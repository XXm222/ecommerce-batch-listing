import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type { CollectionState, Shop, ShopGoods } from '../src/types';
import { BrowserBridge } from './browser-bridge';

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
};

/** 每个商品最多下载几张图：主图 + 详情图，够看就行，别把磁盘塞满。 */
const IMAGE_LIMIT = 12;
const IMAGE_MAX_BYTES = 12 * 1024 * 1024;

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
export function imageUrlOf(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (raw.startsWith('//')) return `https:${raw}`;
  return /^https?:\/\//i.test(raw) ? raw : '';
}

const cents = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? (n / 100).toFixed(2) : '';
};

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
  private catalogue: ShopGoods[] = [];
  get busy() {
    return !!this.controller;
  }
  constructor(
    private decrypt: (shop: Shop) => Promise<string>,
    private emit: (state: CollectionState) => void,
    private validShop: (shop: Shop) => boolean,
  ) {}
  private update(patch: Partial<CollectionState>) {
    this.state = { ...this.state, ...patch };
    this.emit(this.state);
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
  /** 确认浏览器停在这家店的后台，停错了就给出可照做的提示。 */
  private async ensureShop() {
    const shop = this.shop!;
    if (!shop.douyinShopId) return;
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
  private async apiList() {
    const seen = new Map<string, ShopGoods>();
    let total = 0;
    let worked = false;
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
      if (!fresh || (total && this.catalogue.length >= total) || !parsed.rows.length) break;
    }
    return worked ? total : null;
  }
  async list(shop: Shop) {
    this.begin();
    this.shop = shop;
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
      await this.bridge.connect();
      this.guard();
      await this.ensureShop();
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
      const apiTotal = await this.apiList();
      if (apiTotal === null) {
        this.update({ message: '接口没返回商品，改用读取页面表格' });
        await this.openList();
        const seen = new Set<string>();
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
        if (!fresh || !raw.hasNext) break;
        this.update({ message: `正在翻第 ${page + 2} 页` });
        const before = await this.bridge.eval<string>(`(${salePageNumber.toString()})()`);
        const turned = await this.bridge.eval<boolean>(`(${nextSalePage.toString()})()`);
        if (!turned) break;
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
      }
      this.update({
        status: 'ready',
        completeList: true,
        message: `共 ${this.catalogue.length} 件在售商品，勾选后导出`,
      });
      return this.state;
    } finally {
      this.controller = undefined;
      this.shop = undefined;
    }
  }
  /** 下载一张商品图，失败就跳过（不因为一张图毁掉整次导出）。 */
  private async downloadImage(url: string, dir: string, stem: string) {
    try {
      const res = await fetch(url, {
        signal: this.controller?.signal,
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      });
      if (!res.ok) return '';
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared && declared > IMAGE_MAX_BYTES) return '';
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length || bytes.length > IMAGE_MAX_BYTES) return '';
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(
        dir,
        `${stem}.${imageExtension(url, res.headers.get('content-type') || '')}`,
      );
      await fs.writeFile(file, bytes);
      return file;
    } catch {
      return '';
    }
  }
  async export(ids: string[], destination: string) {
    const picked = this.catalogue.filter((good) => ids.includes(good.goodsId));
    if (!picked.length) throw Error('没有选中的商品');
    this.update({ status: 'exporting', message: '正在读取商品详情', exportIds: ids });
    const stem = path.basename(destination, path.extname(destination));
    const imageRoot = path.join(path.dirname(destination), `${stem}_图片`);
    try {
      await this.bridge.connect();
      const rows: Cell[][] = [
        [
          '商品编号',
          '商品标题',
          '售价',
          '划线价',
          '总库存',
          '累计销量',
          '类目',
          '规格',
          '商品编码',
          '规格库存',
          '规格售价',
          '主图文件',
          '图片数',
          '图片目录',
        ],
      ];
      for (const [index, good] of picked.entries()) {
        this.update({ message: `正在读取 ${index + 1}/${picked.length}：${good.title.slice(0, 20)}` });
        const raw = await this.bridge.eval<string>(`(${previewDetail.toString()})(${JSON.stringify(good.goodsId)})`, 20000);
        let detail: Detail | null = null;
        try {
          detail = JSON.parse(raw) as Detail | null;
        } catch {
          detail = null;
        }
        if (!detail) {
          rows.push([good.goodsId, good.title, good.price, '', '', '', '', '', '', '', '', '', 0, '']);
          continue;
        }
        const productId = String(detail.product_id ?? good.goodsId);
        const gallery = (detail.pic || []).map((p) => imageUrlOf(p?.url)).filter(Boolean);
        const single = imageUrlOf(detail.img);
        if (single && !gallery.includes(single)) gallery.unshift(single);
        const folder = path.join(imageRoot, productId);
        const saved: string[] = [];
        for (const [i, url] of gallery.slice(0, IMAGE_LIMIT).entries()) {
          const file = await this.downloadImage(url, folder, `${String(i + 1).padStart(2, '0')}`);
          if (file) saved.push(path.basename(file));
        }
        const category = detail.category_detail || {};
        const categoryPath = ['first_cname', 'second_cname', 'third_cname', 'fourth_cname']
          .map((key) => String(category[key] || ''))
          .filter(Boolean)
          .join(' > ');
        const specs = new Map<string, string>();
        for (const group of detail.spec_detail?.specs || [])
          for (const value of group.values || []) specs.set(String(value.id ?? ''), String(value.name ?? ''));
        const prices = detail.spec_prices || [];
        const common = [
          productId,
          String(detail.name ?? good.title),
          cents(detail.discount_price),
          cents(detail.market_price),
          Number(detail.single_sku_stock ?? 0) || prices.reduce((sum, p) => sum + (Number(p.stock_num) || 0), 0),
          Number(detail.total_buy_num ?? 0),
          categoryPath,
        ];
        const imageCells: Cell[] = [saved[0] || '', saved.length, saved.length ? folder : ''];
        if (!prices.length) rows.push([...common, '', '', '', '', ...imageCells]);
        else
          for (const price of prices)
            rows.push([
              ...common,
              (price.spec_detail_ids || []).map((id) => specs.get(String(id)) || '').filter(Boolean).join(' / '),
              price.code || '',
              Number(price.stock_num ?? 0),
              cents(price.price),
              ...imageCells,
            ]);
      }
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await writeWorkbook(
        [
          {
            name: '在售商品',
            rows,
            widths: [22, 52, 12, 12, 10, 10, 40, 24, 18, 10, 12, 20, 8, 40],
          },
        ],
        destination,
      );
      const shots = rows.length - 1;
      this.update({
        status: 'done',
        message: `已导出 ${picked.length} 件商品（${shots} 个 SKU），图片在 ${path.basename(imageRoot)}`,
        outputPath: destination,
      });
      return this.state;
    } finally {
      this.controller = undefined;
    }
  }
  /** 抖店采集目前只出 Excel，不进商品库，明确告诉调用方。 */
  async saveToLibrary() {
    throw Error('抖店的店铺商品采集目前只支持导出 Excel，暂不支持存入商品库');
  }
}
