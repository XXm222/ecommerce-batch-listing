import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError } from '../execution';
import { saveImage } from '../importer';
import { exportProductWorkbook } from '../workbook-export';
import { TAOBAO_LOGIN_URL, TAOBAO_WORKBENCH, TaobaoLogin } from './taobao-login';
import type { CollectionState, Product, Shop, ShopGoods } from '../../src/types';

/**
 * 淘宝 / 千牛店铺商品采集与导出（方案 B：CDP 网络抓包优先 + 增强 DOM 兜底）。
 *
 * - 登录入口走千牛官网（loginmyseller.taobao.com），同时信任淘宝 C 店与天猫编辑域；
 * - 列表采集：先开 CDP network 捕获千牛前端自己发出的商品列表 XHR/JSONP 响应，
 *   再与增强版 DOM 行解析融合（兼容新版 div[role=row] / 中英文冒号 / 真实编辑链接），
 *   优先点 SPA「下一页」翻页并校验跨页变化；
 * - 详情采集：打开编辑页前开启 CDP network 抓包，优先从接口 JSON 提取标题/类目/品牌/SKU/图片，
 *   并与 DOM 表单读取互补融合；一口价单规格自动兜底生成默认 SKU。
 */
const LIST_URL = 'https://myseller.taobao.com/home.htm/SellManage/on_sale';
const TAOBAO_ITEM_V2_URL = 'https://item.upload.taobao.com/sell/v2/publish.htm?itemId=';
const TAOBAO_ITEM_PUBLISH_URL = 'https://item.publish.taobao.com/sell/publish.htm?itemId=';
const TMALL_ITEM_URL = 'https://sell.publish.tmall.com/tmall/itemEdit.htm?itemId=';
const EDIT_HOSTS = new Set([
  'item.upload.taobao.com',
  'item.publish.taobao.com',
  'upload.taobao.com',
  'sell.publish.tmall.com',
]);
const TRUSTED_ORIGINS = [
  TAOBAO_LOGIN_URL,
  'https://loginmyseller.taobao.com',
  'https://havanalogin.taobao.com',
  'https://login.taobao.com',
  'https://qianniu.taobao.com',
  'https://sell.publish.tmall.com',
  'https://item.publish.taobao.com',
  'https://item.upload.taobao.com',
  'https://upload.taobao.com',
];
const PAGE_SIZE = 20;

export type TaobaoShopChannel = 'taobao' | 'tmall' | '';

/** 校验并规范化淘宝 / 天猫商品编辑页链接，拒绝非编辑域名或带凭据的地址。 */
export function normalizeTaobaoEditUrl(raw: string): string {
  let text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) text = `https:${text}`;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
    if (!EDIT_HOSTS.has(parsed.hostname.toLowerCase())) return '';
    return parsed.href;
  } catch {
    return '';
  }
}

/** 从编辑页或页面链接推断当前店铺归属通道（淘宝 C 店/企业店 vs 天猫店）。 */
export function detectTaobaoShopChannel(urlOrUrls: string | string[]): TaobaoShopChannel {
  const list = Array.isArray(urlOrUrls) ? urlOrUrls : [urlOrUrls];
  let sawTmall = false;
  for (const raw of list) {
    const norm = normalizeTaobaoEditUrl(raw);
    if (!norm) continue;
    const host = new URL(norm).hostname.toLowerCase();
    if (host === 'sell.publish.tmall.com') {
      sawTmall = true;
    } else {
      return 'taobao';
    }
  }
  return sawTmall ? 'tmall' : '';
}

/** 用同店铺已验证的编辑页地址作为模板，仅保留域名路径与目标商品 ID 参数（避免串入上件类目/草稿参数）。 */
export function applyTaobaoEditUrlTemplate(templateUrl: string, goodsId: string): string {
  const norm = normalizeTaobaoEditUrl(templateUrl);
  const id = String(goodsId || '').trim();
  if (!norm || !id) return '';
  const parsed = new URL(norm);
  const idParam = parsed.searchParams.has('itemId')
    ? 'itemId'
    : parsed.searchParams.has('item_num_id')
      ? 'item_num_id'
      : parsed.searchParams.has('id')
        ? 'id'
        : '';
  if (!idParam) return '';
  const clean = new URL(`${parsed.origin}${parsed.pathname}`);
  clean.searchParams.set(idParam, id);
  return clean.href;
}

/** 生成有序且去重的淘宝/天猫编辑页候选地址：优先真实链接与店铺已验证入口，默认淘宝优先、天猫兜底。 */
export function buildTaobaoEditCandidates(
  goodsId: string,
  options: {
    editUrl?: string;
    preferredEditUrl?: string;
    shopChannel?: TaobaoShopChannel;
  } = {},
): string[] {
  const id = String(goodsId || '').trim();
  if (!id) return [];
  const candidates: string[] = [];
  const push = (url: string) => {
    const norm = normalizeTaobaoEditUrl(url);
    if (norm && !candidates.includes(norm)) candidates.push(norm);
  };

  if (options.editUrl) push(options.editUrl);
  if (options.preferredEditUrl) push(applyTaobaoEditUrlTemplate(options.preferredEditUrl, id));

  const effectiveChannel =
    options.shopChannel ||
    detectTaobaoShopChannel([options.preferredEditUrl || '', options.editUrl || '']);

  const fallbacks =
    effectiveChannel === 'tmall'
      ? [`${TMALL_ITEM_URL}${id}`, `${TAOBAO_ITEM_V2_URL}${id}`, `${TAOBAO_ITEM_PUBLISH_URL}${id}`]
      : [`${TAOBAO_ITEM_V2_URL}${id}`, `${TAOBAO_ITEM_PUBLISH_URL}${id}`, `${TMALL_ITEM_URL}${id}`];

  for (const url of fallbacks) push(url);
  return candidates;
}

/** 识别天猫/淘宝发布页的跨平台或权限报错（例如淘宝店误跳天猫编辑页报「商品发布错误：商品类目未授权」）。 */
export function detectTaobaoEditPageError(bodyText: string): string {
  const text = String(bodyText || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (/商品发布错误/.test(text) && /商品类目未授权/.test(text)) {
    return '商品发布错误：商品类目未授权';
  }
  const match = text.match(
    /(商品类目未授权|商品发布错误|非天猫商家|无权(?:限)?(?:编辑|访问|发布|操作)|您没有权限|没有该商品|商品不存在|宝贝不存在|很抱歉，您查看的页面找不到了|页面不存在)/,
  );
  return match ? match[1] : '';
}

const SHOWN = `const shown=(e)=>{if(!e)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&getComputedStyle(e).visibility!=='hidden';};`;
const script = (body: string) => `(() => {${SHOWN}${body}})()`;

/** 增强版列表页 DOM 兜底脚本：兼容 tr / div[role=row] / Fusion 表格与中英文 ID 格式。 */
export const READ_LIST = script(
  `const t=(e)=>(e?.innerText||'').replace(/\\s+/g,' ').trim();` +
    `const rawRows=[...document.querySelectorAll('tr,[role="row"],.next-table-row,[data-row-key],[class*="table-row"],[class*="item-row"],[class*="goods-row"]')].filter(r=>shown(r)&&!r.closest('thead'));` +
    `const seen=new Set();const rows=[];` +
    `const editHostRe=/^https?:\\/\\/(?:item\\.upload\\.taobao|item\\.publish\\.taobao|upload\\.taobao|sell\\.publish\\.tmall)\\.com\\//i;` +
    `for(const r of rawRows){` +
    `const text=t(r);if(!text)continue;` +
    `const links=[...r.querySelectorAll('a[href]')];` +
    `const editLink=links.find(a=>editHostRe.test(a.href))||links.find(a=>/编辑/.test(t(a))&&/^https?:/i.test(a.href));` +
    `const idLink=editLink||links.find(a=>/[?&](?:itemId|item_num_id|goods_id|id)=\\d{6,}/i.test(a.href));` +
    `const linkId=idLink?.href?.match(/[?&](?:itemId|item_num_id|goods_id|id)=(\\d{6,})/i)?.[1]||'';` +
    `const textId=text.match(/(?:商品|宝贝)?\\s*ID\\s*[:：]\\s*(\\d{6,})/i)?.[1]||'';` +
    `const keyAttr=(r.getAttribute('data-row-key')||'').trim();` +
    `const keyId=/^\\d{6,}$/.test(keyAttr)?keyAttr:'';` +
    `const goodsId=textId||linkId||keyId;if(!goodsId||seen.has(goodsId))continue;seen.add(goodsId);` +
    `const cells=[...r.querySelectorAll('td,[role="gridcell"],[role="cell"]')].map(td=>t(td)).filter(Boolean);` +
    `const imgs=[...r.querySelectorAll('img')].map(i=>({el:i,src:i.currentSrc||i.src||i.getAttribute('data-src')||i.getAttribute('data-ks-lazyload')||'',b:i.getBoundingClientRect()})).filter(x=>x.src&&!/\\.svg(?:\\?|$)|^data:/i.test(x.src));` +
    `const mainImg=imgs.find(x=>x.b.width>=28||x.b.height>=28)||imgs[0];` +
    `const bgEl=!mainImg?[...r.querySelectorAll('[style*="background-image"]')].find(el=>/url\\(/i.test(el.getAttribute('style')||'')):null;` +
    `const bgSrc=bgEl?(bgEl.getAttribute('style')||'').match(/url\\(["']?([^"')]+)["']?\\)/i)?.[1]||'':'';` +
    `const titleEl=r.querySelector('[class*="title"],[class*="Title"],a[title]');` +
    `const rawTitle=titleEl?(titleEl.getAttribute('title')||t(titleEl)):text.split(/(?:商品|宝贝)?\\s*ID\\s*[:：]/i)[0];` +
    `const priceCell=cells.find(c=>/^[¥￥]?\\s*\\d+(?:\\.\\d+)?/.test(c))||cells[1]||'';` +
    `rows.push({goodsId,title:(rawTitle||'').trim(),cells,price:priceCell,thumbnail:mainImg?mainImg.src:bgSrc,editUrl:editLink?.href||''});` +
    `}` +
    `const pageLinks=[...document.querySelectorAll('a[href]')].map(a=>a.href||'');` +
    `const shopChannel=pageLinks.some(h=>/^https?:\\/\\/(?:item\\.upload|item\\.publish|upload)\\.taobao\\.com\\//i.test(h))?'taobao':pageLinks.some(h=>/^https?:\\/\\/sell\\.publish\\.tmall\\.com\\//i.test(h))?'tmall':'';` +
    `const bodyText=t(document.body);` +
    `const totalMatch=bodyText.match(/共\\s*(\\d+)\\s*(?:件商品|件|条)/)||bodyText.match(/出售中\\s*[（(]\\s*(\\d+)\\s*[）)]/);` +
    `const pageMatch=bodyText.match(/\\b(\\d+)\\s*\\/\\s*(\\d+)\\b/);` +
    `const hasNext=!![...document.querySelectorAll('button,a')].find(el=>shown(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true'&&(/^(?:下一页|下页|next)$/i.test(t(el))||el.classList.contains('next-next')));` +
    `const empty=/共\\s*0\\s*(?:件商品|件|条)|暂无(?:出售中)?商品|没有找到符合条件的商品/.test(bodyText);` +
    `return {rows,shopChannel,total:totalMatch?Number(totalMatch[1]):null,pages:pageMatch?Number(pageMatch[2]):null,hasNext,empty,ready:rows.length>0||empty};`,
);

/** 自动关闭千牛/天猫页面的营销公告、新手引导等遮挡弹窗（绝不误点删除/下架/提交等业务按钮）。 */
export const DISMISS_POPUPS = script(
  `const t=(e)=>(e?.innerText||e?.getAttribute?.('aria-label')||e?.getAttribute?.('title')||'').replace(/\\s+/g,' ').trim();` +
    `const safeClose=/^(?:知道了|我知道了|暂不处理|暂不|以后再说|下次再说|不再提示|跳过|关闭|close|×|✕|✖)$/i;` +
    `const modals=[...document.querySelectorAll('[role="dialog"],.next-dialog,.next-overlay-inner,.ant-modal,.sell-modal,[class*="guide-modal"],[class*="popup"],[class*="modal-wrap"]')].filter(shown);` +
    `let closed=0;` +
    `for(const m of modals){` +
    `const mt=t(m);if(/安全验证|滑块|短信验证|扫码登录|账号登录|确认删除|确认下架/.test(mt))continue;` +
    `const closeBtn=m.querySelector('.next-dialog-close,.ant-modal-close,[aria-label="Close"],[aria-label="关闭"],[class*="close-btn"],[class*="modal-close"]');` +
    `if(closeBtn&&shown(closeBtn)){closeBtn.click();closed++;continue;}` +
    `const btns=[...m.querySelectorAll('button,a,[role="button"]')].filter(shown);` +
    `const safeBtn=btns.find(b=>safeClose.test(t(b)));` +
    `if(safeBtn){safeBtn.click();closed++;}` +
    `}` +
    `return closed;`,
);

/** 尝试点击千牛列表页的「下一页」按钮（SPA 内翻页，避免整页重载）。 */
export const CLICK_NEXT_PAGE = script(
  `const t=(e)=>(e?.innerText||'').replace(/\\s+/g,' ').trim();` +
    `const btn=[...document.querySelectorAll('button,a')].find(el=>shown(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true'&&!el.classList.contains('disabled')&&(/^(?:下一页|下页|next)$/i.test(t(el))||el.classList.contains('next-next')));` +
    `if(!btn)return false;btn.click();return true;`,
);

/** 抽取编辑页的商品资料（DOM 兜底，兼容天猫与淘宝 C 店表单字段并识别发布错误页）。 */
export const READ_ITEM = script(
  `const read=(id)=>{const r=document.getElementById('sell-field-'+id);if(!r)return null;` +
    `const i=[...r.querySelectorAll('input,textarea')].find(x=>shown(x)&&!['checkbox','radio','file','hidden'].includes(x.type));` +
    `return i?i.value:null;};` +
    `const imgs=(id)=>{const r=document.getElementById('sell-field-'+id);if(!r)return [];` +
    `return [...r.querySelectorAll('img')].map(i=>i.src).filter(s=>s&&!s.endsWith('.svg'));};` +
    `const firstImgs=(ids)=>{for(const id of ids){const list=imgs(id);if(list.length)return list;}return [];};` +
    `const radioIndex=(id)=>{const r=document.getElementById('sell-field-'+id);if(!r)return null;` +
    `const rs=[...r.querySelectorAll('input[type=radio]')];const i=rs.findIndex(x=>x.checked);return i<0?null:i;};` +
    `const titleInputFallback=()=>{const i=[...document.querySelectorAll('input[name="title"],textarea[name="title"]')].find(x=>shown(x));return i?i.value:null;};` +
    `const title=read('title')||titleInputFallback();` +
    `const bodyText=(document.body?.innerText||'').replace(/\\s+/g,' ').trim();` +
    `const hasTitleField=!!document.getElementById('sell-field-title')||!!title;` +
    `let pageError='';` +
    `if(!hasTitleField&&bodyText){` +
    `if(/商品发布错误/.test(bodyText)&&/商品类目未授权/.test(bodyText))pageError='商品发布错误：商品类目未授权';` +
    `else{const em=bodyText.match(/(商品类目未授权|商品发布错误|非天猫商家|无权(?:限)?(?:编辑|访问|发布|操作)|您没有权限|没有该商品|商品不存在|宝贝不存在|很抱歉，您查看的页面找不到了|页面不存在)/);if(em)pageError=em[1];}` +
    `}` +
    `const trs=[...document.querySelectorAll('#sell-field-sku table tbody tr')];` +
    `return JSON.stringify({` +
    `title,code:read('p-13021751'),outerId:read('outerId'),price:read('price'),quantity:read('quantity'),` +
    `category:(()=>{const r=document.getElementById('sell-field-category');return r?(r.innerText||'').replace(/\\s+/g,' ').trim():null;})(),` +
    `brand:(()=>{const r=document.getElementById('sell-field-p-20000');if(!r)return null;` +
    `const i=[...r.querySelectorAll('input')].filter(shown).find(x=>x.type==='text');return i?(i.value||'').trim()||null:null;})(),` +
    `main:firstImgs(['mainImagesGroup','images','itemImages']),threeToFour:imgs('threeToFourImages'),detail:firstImgs(['descRepublicOfSell','desc','wirelessDesc']),whiteBg:imgs('yinHeWhiteBgImage'),` +
    `extractWay:radioIndex('tmExtractWay')??radioIndex('extractWay'),deliveryTime:radioIndex('tmDeliveryTime')??radioIndex('deliveryTime'),shelfTime:radioIndex('shelfTime'),` +
    `location:(()=>{const r=document.getElementById('sell-field-location');if(!r)return null;` +
    `const t=(r.innerText||'').replace(/\\s+/g,' ').trim();` +
    `const m=t.match(/([^ ]+)\\s*\\/\\s*([^ ]+)\\s*$/);return m?{province:m[1],city:m[2]}:null;})(),` +
    `auctionPoint:read('auctionPoint'),pageUrl:location.href,pageError,` +
    `skus:trs.map(tr=>({props:[...tr.querySelectorAll('td.is-sale-prop')].map(td=>(td.innerText||'').replace(/\\s+/g,' ').trim()).filter(Boolean),` +
    `price:tr.querySelector('td.sell-sku-cell-money input')?.value??null,` +
    `qty:tr.querySelector('td.sell-sku-cell-number input')?.value??null}))});`,
);

/** 解析标准 JSON 或淘宝 mtop JSONP（如 `mtopjsonp1({...})`）。 */
export function parseJsonOrJsonp(body: unknown): unknown {
  if (body && typeof body === 'object') return body;
  if (typeof body !== 'string') return null;
  const trimmed = body.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/^[a-zA-Z0-9_$.]+\(([\s\S]+)\);?$/);
    if (!match) return null;
    try {
      return JSON.parse(match[1]);
    } catch {
      return null;
    }
  }
}

export function normalizeTaobaoImageUrl(raw: string): string {
  let url = String(raw || '').trim();
  if (!url) return '';
  if (url.startsWith('//')) url = `https:${url}`;
  if (!/^https?:\/\//i.test(url)) return '';
  return url
    .replace(/_\d+x\d+(?:xz|q\d+)?\.jpg_\.webp$/i, '')
    .replace(/_\d+x\d+q\d+_\.webp$/i, '')
    .replace(/_\d+x\d+(?:q\d+)?\.(?:jpg|png|webp)$/i, '')
    .replace(/_Q\d+\.jpg_\.webp$/i, '');
}

type CapturedListItem = {
  goodsId: string;
  title: string;
  price: string;
  thumbnail: string;
  editUrl: string;
};

/** 从千牛/淘宝列表 XHR JSON 中通用提取商品数组与总数（兼容多层嵌套与 Schema 对象字段）。 */
export function extractTaobaoListFromJson(payload: unknown): {
  items: CapturedListItem[];
  total: number | null;
} {
  const items = new Map<string, CapturedListItem>();
  let total: number | null = null;
  const visited = new Set<unknown>();

  const pickText = (v: unknown): string => {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number') return String(v).trim();
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      for (const k of ['text', 'value', 'title', 'content', 'label', 'name', 'url', 'src']) {
        if (typeof o[k] === 'string' && o[k].trim()) return o[k].trim();
        if (typeof o[k] === 'number') return String(o[k]).trim();
      }
    }
    return '';
  };

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 14 || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
      for (const entry of node) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const rec = entry as Record<string, unknown>;
          const rawId =
            rec.itemId ??
            rec.item_id ??
            rec.numIid ??
            rec.num_iid ??
            rec.goodsId ??
            rec.auctionId ??
            rec.id;
          const idText = pickText(rawId);
          const titleText = pickText(
            rec.title ?? rec.itemName ?? rec.goodsName ?? rec.itemTitle ?? rec.name,
          );
          if (/^\d{6,}$/.test(idText) && titleText.length >= 2) {
            const goodsId = idText;
            const priceText = pickText(
              rec.price ?? rec.reservePrice ?? rec.minPrice ?? rec.priceText ?? rec.sellPrice ?? '',
            );
            const imgText = pickText(
              rec.picUrl ?? rec.pic_url ?? rec.img ?? rec.itemImg ?? rec.mainImg ?? rec.image ?? '',
            );
            const directEdit = normalizeTaobaoEditUrl(
              pickText(
                rec.editUrl ??
                  rec.editLink ??
                  rec.editItemUrl ??
                  rec.itemEditUrl ??
                  rec.publishUrl ??
                  rec.publishLink ??
                  '',
              ),
            );
            let editUrl = directEdit;
            if (!editUrl) {
              for (const actionKey of [
                'operations',
                'actions',
                'buttons',
                'operate',
                'operates',
                'btns',
                'links',
              ]) {
                const list = rec[actionKey];
                if (!Array.isArray(list)) continue;
                for (const action of list) {
                  if (!action || typeof action !== 'object') continue;
                  const ao = action as Record<string, unknown>;
                  const candidate = normalizeTaobaoEditUrl(
                    pickText(ao.url ?? ao.href ?? ao.link ?? ao.actionUrl ?? ao.editUrl ?? ''),
                  );
                  if (!candidate) continue;
                  const label = pickText(ao.text ?? ao.label ?? ao.title ?? ao.name ?? '');
                  if (/编辑/.test(label)) {
                    editUrl = candidate;
                    break;
                  }
                  if (!editUrl) editUrl = candidate;
                }
                if (editUrl) break;
              }
            }
            items.set(goodsId, {
              goodsId,
              title: titleText,
              price: priceText,
              thumbnail: imgText ? normalizeTaobaoImageUrl(imgText) : '',
              editUrl,
            });
          }
        }
        walk(entry, depth + 1);
      }
      return;
    }
    const obj = node as Record<string, unknown>;
    if (total === null) {
      for (const key of ['totalCount', 'totalItem', 'totalNumber', 'total', 'totalElements']) {
        const v = obj[key];
        if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1000000) {
          total = v;
          break;
        }
        if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
          total = Number(v.trim());
          break;
        }
      }
    }
    for (const value of Object.values(obj)) walk(value, depth + 1);
  };

  walk(payload, 0);
  return { items: [...items.values()], total };
}

export type TaobaoCollectedSku = {
  props: string[];
  price: string;
  qty: string;
  code?: string;
};

const skuIdentityKey = (sku: { props?: string[] }) =>
  (sku.props || [])
    .map((p) =>
      String(p || '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join('\u0001');

/**
 * 合并 DOM 采集与网络抓包采集到的 SKU 列表：
 * - 淘宝/天猫编辑页的 SKU 表常为虚拟滚动，可视区只渲染十几行；不能只要 domSkus 非空就丢弃更全的 netSkus。
 * - 优先保留条数更全的一侧为主序，并用另一侧补齐缺失的 price / qty / code。
 */
export function mergeTaobaoCollectedSkus(
  domSkus: TaobaoCollectedSku[] = [],
  netSkus: TaobaoCollectedSku[] = [],
): TaobaoCollectedSku[] {
  const clean = (list: TaobaoCollectedSku[]) =>
    (list || [])
      .filter(
        (s) => s && (s.props?.length || String(s.price || '').trim() || String(s.qty || '').trim()),
      )
      .map((s) => ({
        props: (s.props || [])
          .map((p) =>
            String(p || '')
              .replace(/\s+/g, ' ')
              .trim(),
          )
          .filter(Boolean),
        price: String(s.price ?? '').trim(),
        qty: String(s.qty ?? '').trim(),
        ...(s.code ? { code: String(s.code).trim() } : {}),
      }));

  const dom = clean(domSkus);
  const net = clean(netSkus);
  if (!dom.length) return net;
  if (!net.length) return dom;

  const primary = net.length > dom.length ? net : dom;
  const secondary = net.length > dom.length ? dom : net;
  const byKey = new Map<string, TaobaoCollectedSku>();
  for (const s of secondary) {
    const key = skuIdentityKey(s);
    if (key && !byKey.has(key)) byKey.set(key, s);
  }
  const seenKeys = new Set<string>();
  const merged: TaobaoCollectedSku[] = primary.map((s) => {
    const key = skuIdentityKey(s);
    if (key) seenKeys.add(key);
    const extra = key ? byKey.get(key) : undefined;
    if (!extra) return s;
    return {
      props: s.props.length ? s.props : extra.props,
      price: s.price || extra.price,
      qty: s.qty !== '' ? s.qty : extra.qty,
      ...(s.code || extra.code ? { code: s.code || extra.code } : {}),
    };
  });
  for (const s of secondary) {
    const key = skuIdentityKey(s);
    if (key && !seenKeys.has(key)) {
      seenKeys.add(key);
      merged.push(s);
    }
  }
  return merged;
}

/** 读取当前可见的 SKU 表格行及虚拟滚动容器状态（配合节点侧分步滚动，避免依赖 eval await）。 */
const READ_VISIBLE_SKU_SLICE = script(
  `const root=document.getElementById('sell-field-sku');if(!root)return JSON.stringify({rows:[],scroll:null});` +
    `const readRows=()=>[...root.querySelectorAll('table tbody tr')].map(tr=>({` +
    `props:[...tr.querySelectorAll('td.is-sale-prop')].map(td=>(td.innerText||'').replace(/\\s+/g,' ').trim()).filter(Boolean),` +
    `price:tr.querySelector('td.sell-sku-cell-money input')?.value??'',` +
    `qty:tr.querySelector('td.sell-sku-cell-number input')?.value??'',` +
    `code:tr.querySelector('td.sell-sku-cell-outerId input,td[class*="outer"] input')?.value??''` +
    `})).filter(r=>r.props.length||r.price||r.qty);` +
    `const scrollers=[...root.querySelectorAll('*')].filter(el=>{if(!shown(el))return false;const st=getComputedStyle(el);return /(auto|scroll)/.test(st.overflowY)&&el.scrollHeight>el.clientHeight+8;})` +
    `.sort((a,b)=>(b.scrollHeight-b.clientHeight)-(a.scrollHeight-a.clientHeight));` +
    `const sc=scrollers[0]||null;` +
    `return JSON.stringify({rows:readRows(),scroll:sc?{top:sc.scrollTop,height:sc.scrollHeight,client:sc.clientHeight}:null});`,
);

const STEP_SKU_SCROLL = (nextTop: number) =>
  script(
    `const root=document.getElementById('sell-field-sku');if(!root)return false;` +
      `const scrollers=[...root.querySelectorAll('*')].filter(el=>{if(!shown(el))return false;const st=getComputedStyle(el);return /(auto|scroll)/.test(st.overflowY)&&el.scrollHeight>el.clientHeight+8;})` +
      `.sort((a,b)=>(b.scrollHeight-b.clientHeight)-(a.scrollHeight-a.clientHeight));` +
      `const sc=scrollers[0];if(!sc)return false;sc.scrollTop=${Math.max(0, Math.round(nextTop))};sc.dispatchEvent(new Event('scroll'));return true;`,
  );

type CapturedItemData = {
  title?: string;
  code?: string;
  outerId?: string;
  category?: string;
  brand?: string;
  price?: string;
  quantity?: string;
  main?: string[];
  detail?: string[];
  skus?: { props: string[]; price: string; qty: string; code?: string }[];
};

/** 从千牛/天猫/淘宝编辑页 XHR JSON 中提取核心商品详情字段（供方案 B 与 DOM 融合）。 */
export function extractTaobaoItemFromJson(
  payload: unknown,
  goodsId: string,
): CapturedItemData | null {
  const text = (() => {
    try {
      return JSON.stringify(payload);
    } catch {
      return '';
    }
  })();
  if (!text || !text.includes(goodsId)) return null;

  const result: CapturedItemData = {};
  const mainUrls = new Set<string>();
  const detailUrls = new Set<string>();
  const skus: { props: string[]; price: string; qty: string; code?: string }[] = [];
  const visited = new Set<unknown>();

  const placeholderTitle = /^(?:宝贝标题|商品标题|标题|title)$/i;
  let fallbackTitle = '';

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 12 || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
      for (const el of node) walk(el, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.title === 'string') {
      const candidate = obj.title.trim();
      if (candidate.length >= 2 && !placeholderTitle.test(candidate)) {
        const ownsId = String(obj.itemId ?? obj.numIid ?? obj.goodsId ?? obj.id ?? '') === goodsId;
        if (ownsId) result.title = candidate;
        else if (!fallbackTitle) fallbackTitle = candidate;
      }
    }
    if (!result.outerId && typeof obj.outerId === 'string' && obj.outerId.trim()) {
      result.outerId = obj.outerId.trim();
    }
    if (!result.price && (typeof obj.price === 'string' || typeof obj.price === 'number')) {
      const p = String(obj.price).trim();
      if (/^\d+(?:\.\d+)?$/.test(p)) result.price = p;
    }
    if (
      !result.quantity &&
      (typeof obj.quantity === 'string' || typeof obj.quantity === 'number')
    ) {
      const q = String(obj.quantity).trim();
      if (/^\d+$/.test(q)) result.quantity = q;
    }
    if (!result.category && typeof obj.catName === 'string' && obj.catName.trim()) {
      result.category = obj.catName.trim();
    }
    if (!result.brand && typeof obj.brandName === 'string' && obj.brandName.trim()) {
      result.brand = obj.brandName.trim();
    }
    for (const imgKey of ['images', 'itemImages', 'mainImages', 'picUrls']) {
      const arr = obj[imgKey];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const u =
            typeof item === 'string'
              ? item
              : item && typeof item === 'object'
                ? String(
                    (item as Record<string, unknown>).url ||
                      (item as Record<string, unknown>).src ||
                      '',
                  )
                : '';
          const norm = normalizeTaobaoImageUrl(u);
          if (norm) mainUrls.add(norm);
        }
      }
    }
    if (typeof obj.desc === 'string' && obj.desc.includes('<img')) {
      const matches = obj.desc.matchAll(/src=["']([^"']+)["']/gi);
      for (const m of matches) {
        const norm = normalizeTaobaoImageUrl(m[1]);
        if (norm) detailUrls.add(norm);
      }
    }
    const skuCandidateList =
      (Array.isArray(obj.skuList) && obj.skuList) ||
      (Array.isArray(obj.skus) && obj.skus) ||
      (Array.isArray(obj.skuData) && obj.skuData) ||
      (Array.isArray(obj.dataSource) &&
        obj.dataSource.some(
          (row) =>
            row &&
            typeof row === 'object' &&
            ('skuPrice' in (row as Record<string, unknown>) ||
              'skuQuantity' in (row as Record<string, unknown>) ||
              'skuOuterId' in (row as Record<string, unknown>)),
        ) &&
        obj.dataSource);
    if (skuCandidateList) {
      const list = skuCandidateList as unknown[];
      for (const rawSku of list) {
        if (!rawSku || typeof rawSku !== 'object') continue;
        const s = rawSku as Record<string, unknown>;
        const price = String(s.skuPrice ?? s.price ?? '').trim();
        const qty = String(s.skuQuantity ?? s.quantity ?? s.stock ?? '0').trim();
        if (!price && !qty) continue;
        const props: string[] = [];
        if (Array.isArray(s.props)) {
          for (const p of s.props) {
            if (typeof p === 'string' && p.trim()) props.push(p.trim());
            else if (p && typeof p === 'object') {
              const label = String(
                (p as Record<string, unknown>).text ??
                  (p as Record<string, unknown>).value ??
                  (p as Record<string, unknown>).name ??
                  '',
              ).trim();
              if (label) props.push(label);
            }
          }
        } else if (typeof s.propText === 'string' && s.propText.trim()) {
          props.push(s.propText.trim());
        }
        skus.push({
          props,
          price,
          qty,
          code: typeof s.skuOuterId === 'string' ? s.skuOuterId.trim() : undefined,
        });
      }
    }
    for (const value of Object.values(obj)) walk(value, depth + 1);
  };

  walk(payload, 0);
  if (!result.title && fallbackTitle) result.title = fallbackTitle;
  if (mainUrls.size) result.main = [...mainUrls];
  if (detailUrls.size) result.detail = [...detailUrls];
  if (skus.length) result.skus = skus;
  return result.title || result.main?.length || result.skus?.length ? result : null;
}

/** 把任意图片 URL 的字节转成 JPEG（借页面 canvas，绕开 alicdn 强制 webp）。 */
const TO_JPEG = (base64: string) =>
  `(async () => {const bin=atob(${JSON.stringify(base64)});const arr=new Uint8Array(bin.length);` +
  `for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);` +
  `const bmp=await createImageBitmap(new Blob([arr],{type:'image/webp'}));` +
  `const c=document.createElement('canvas');c.width=bmp.width;c.height=bmp.height;` +
  `c.getContext('2d').drawImage(bmp,0,0);return c.toDataURL('image/jpeg',0.92);})()`;

export class TaobaoCollector {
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
  private bridge = new BrowserBridge(TAOBAO_WORKBENCH, TRUSTED_ORIGINS);
  private shop?: Shop;
  private shopChannel: TaobaoShopChannel = '';
  private preferredEditUrl = '';
  get busy() {
    return !!this.controller;
  }
  constructor(
    private directory: string,
    private template: string,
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
    if (this.busy) this.update({ message: '正在停止，已完成商品会保留' });
  }
  private begin() {
    if (this.busy) throw Error('正在读取店铺，请等待当前操作结束');
    this.controller = new AbortController();
  }
  private async login(shop: Shop) {
    this.guard();
    await this.bridge.connect(shop.browserProfile);
    this.guard();
    await new TaobaoLogin(
      this.bridge,
      this.decrypt,
      () => {},
      () => this.guard(),
    ).run(shop, 'reuse');
  }

  /** 方案 B：从 CDP 网络抓包中提取千牛商品列表接口响应。 */
  private async captureNetworkList(): Promise<{
    items: CapturedListItem[];
    total: number | null;
  }> {
    try {
      const list = await this.bridge.call<{
        requests?: { requestId: string; url: string; completed?: boolean; status?: number }[];
      }>('network', { cmd: 'list' });
      const merged = new Map<string, CapturedListItem>();
      let total: number | null = null;
      const candidates = [...(list?.requests || [])]
        .reverse()
        .filter(
          (r) =>
            r.completed &&
            r.status === 200 &&
            /(?:taobao|tmall)\.com/i.test(r.url || '') &&
            !/\.(?:js|css|png|jpg|jpeg|webp|svg|woff2?|ico)(?:\?|$)/i.test(r.url || ''),
        )
        .slice(0, 25);
      for (const req of candidates) {
        try {
          const detail = await this.bridge.call<{ responseBody?: unknown; body?: unknown }>(
            'network',
            { cmd: 'detail', requestId: req.requestId },
          );
          const parsed = parseJsonOrJsonp(detail?.responseBody ?? detail?.body);
          if (!parsed) continue;
          const extracted = extractTaobaoListFromJson(parsed);
          if (extracted.total !== null && total === null) total = extracted.total;
          for (const item of extracted.items) {
            if (!merged.has(item.goodsId)) merged.set(item.goodsId, item);
          }
          if (merged.size >= PAGE_SIZE) break;
        } catch {
          /* ignore non-JSON or evicted response */
        }
      }
      return { items: [...merged.values()], total };
    } catch {
      return { items: [], total: null };
    }
  }

  /** 方案 B：从 CDP 网络抓包中提取编辑页商品详情接口响应。 */
  private async captureNetworkItem(goodsId: string): Promise<CapturedItemData | null> {
    try {
      const list = await this.bridge.call<{
        requests?: { requestId: string; url: string; completed?: boolean; status?: number }[];
      }>('network', { cmd: 'list' });
      const candidates = [...(list?.requests || [])]
        .reverse()
        .filter(
          (r) =>
            r.completed &&
            r.status === 200 &&
            /(?:taobao|tmall)\.com/i.test(r.url || '') &&
            !/\.(?:js|css|png|jpg|jpeg|webp|svg|woff2?|ico)(?:\?|$)/i.test(r.url || ''),
        )
        .slice(0, 30);
      for (const req of candidates) {
        try {
          const detail = await this.bridge.call<{ responseBody?: unknown; body?: unknown }>(
            'network',
            { cmd: 'detail', requestId: req.requestId },
          );
          const parsed = parseJsonOrJsonp(detail?.responseBody ?? detail?.body);
          if (!parsed) continue;
          const extracted = extractTaobaoItemFromJson(parsed, goodsId);
          if (extracted) return extracted;
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  /** 读「出售中」整页列表（CDP 抓包优先 + 增强 DOM 兜底），逐页读完并核对总数。 */
  async list(shop: Shop): Promise<CollectionState> {
    this.begin();
    if (this.shop?.id !== shop.id) {
      this.shopChannel = '';
      this.preferredEditUrl = '';
    }
    this.shop = { ...shop };
    this.update({
      shopId: shop.id,
      shopName: shop.name,
      status: 'listing',
      goods: [],
      completeList: false,
      completed: 0,
      total: 0,
      outputPath: undefined,
      message: '正在登录千牛并核对店铺',
    });
    try {
      await this.login(shop);
      await this.bridge.call('network', { cmd: 'start' }).catch(() => {});
      await this.bridge.navigate(LIST_URL);
      const all = new Map<string, ShopGoods>();
      let total: number | null = null;
      let previousSig = '';

      for (let page = 1; page <= 250; page += 1) {
        this.guard();
        let emptySince = 0;
        let lastNetPoll = 0;
        let cachedNet: { items: CapturedListItem[]; total: number | null } = {
          items: [],
          total: null,
        };
        const raw = await this.bridge.wait(
          async () => {
            this.guard();
            await this.bridge.eval<number>(DISMISS_POPUPS).catch(() => 0);
            const dom = await this.bridge.eval<{
              rows: {
                goodsId: string;
                title: string;
                cells: string[];
                price: string;
                thumbnail: string;
                editUrl: string;
              }[];
              shopChannel?: TaobaoShopChannel;
              total: number | null;
              pages: number | null;
              hasNext: boolean;
              empty?: boolean;
              ready: boolean;
            }>(READ_LIST);
            const now = Date.now();
            // 每 ~1.2 秒同步检查一次 CDP 网络抓包：即使千牛新版改 DOM 或用 iframe，也能直接通过接口拿齐商品。
            if (now - lastNetPoll >= 1200) {
              lastNetPoll = now;
              cachedNet = await this.captureNetworkList();
            }
            const domIds = (dom?.rows || []).map((r) => r.goodsId);
            const netIds = cachedNet.items.map((r) => r.goodsId);
            const activeIds = domIds.length ? domIds : netIds;
            const sig = activeIds.slice(0, 5).join(',');

            if (activeIds.length > 0 && (!previousSig || sig !== previousSig)) {
              return { dom, net: cachedNet };
            }
            // 防止 SPA 骨架屏短暂闪现「共 0 条 / 暂无商品」导致误判空店：
            // 只有空态持续 >= 3.5 秒且 CDP 网络也没抓到商品时，才确认真的为空。
            if (dom?.empty && activeIds.length === 0) {
              if (!emptySince) emptySince = now;
              if (now - emptySince >= 3500) {
                const finalNet = await this.captureNetworkList();
                if (finalNet.items.length > 0) return { dom, net: finalNet };
                return { dom, net: finalNet };
              }
            } else {
              emptySince = 0;
            }
            return false;
          },
          25000,
          '千牛在售商品列表未加载，请确认浏览器已停留在千牛出售中页面',
        );

        const dom = raw.dom;
        const net = raw.net.items.length ? raw.net : await this.captureNetworkList();
        const netById = new Map(net.items.map((item) => [item.goodsId, item]));
        const pageTotal = dom.total ?? net.total;
        if (pageTotal !== null) {
          if (total !== null && pageTotal !== total) {
            throw Error('翻页过程中在售商品总数发生变化，请重新读取');
          }
          total = pageTotal;
        }

        // 融合 DOM 与 CDP 抓包结果：优先保留真实编辑链接与接口价格/原图，不再硬填天猫兜底链接。
        const pageIds: string[] = [];
        for (const row of dom.rows) {
          const fromNet = netById.get(row.goodsId);
          const editUrl =
            normalizeTaobaoEditUrl(row.editUrl) || normalizeTaobaoEditUrl(fromNet?.editUrl || '');
          if (editUrl && !this.preferredEditUrl) this.preferredEditUrl = editUrl;
          pageIds.push(row.goodsId);
          all.set(row.goodsId, {
            goodsId: row.goodsId,
            title: fromNet?.title || row.title,
            thumbnail: normalizeTaobaoImageUrl(fromNet?.thumbnail || row.thumbnail),
            price: fromNet?.price || row.price || row.cells[1] || '',
            editUrl,
          });
        }
        // 若 DOM 未抓全但 CDP 接口抓到了本页商品，一并补充。
        for (const item of net.items) {
          if (!all.has(item.goodsId)) {
            const editUrl = normalizeTaobaoEditUrl(item.editUrl);
            if (editUrl && !this.preferredEditUrl) this.preferredEditUrl = editUrl;
            pageIds.push(item.goodsId);
            all.set(item.goodsId, {
              goodsId: item.goodsId,
              title: item.title,
              thumbnail: item.thumbnail,
              price: item.price,
              editUrl,
            });
          }
        }
        const detectedChannel =
          detectTaobaoShopChannel(
            [...all.values()].map((item) => item.editUrl || '').filter(Boolean),
          ) ||
          dom.shopChannel ||
          '';
        if (detectedChannel) this.shopChannel = detectedChannel;

        this.update({
          goods: [...all.values()],
          message: `正在读取第 ${page} 页，已读取 ${all.size} 件在售商品`,
        });

        const pages = total !== null ? Math.ceil(total / PAGE_SIZE) : dom.pages;
        if (total === 0) break;
        if (pages && page >= pages) break;
        if (!pages && !dom.hasNext) break;
        if (all.size > 5000) throw Error('商品数量超过第一版读取范围，请分店铺读取');

        previousSig = pageIds.slice(0, 5).join(',');
        await this.bridge.eval<number>(DISMISS_POPUPS).catch(() => 0);
        await this.bridge.call('network', { cmd: 'start' }).catch(() => {});
        const clickedNext = await this.bridge.eval<boolean>(CLICK_NEXT_PAGE).catch(() => false);
        if (!clickedNext) {
          await this.bridge.navigate(`${LIST_URL}?current=${page + 1}&pageSize=${PAGE_SIZE}`);
        }
      }

      if (total !== null && all.size !== total) {
        throw Error(`已读取 ${all.size} 件商品，与后台总数 ${total} 不一致，请重新读取`);
      }
      this.update({
        completeList: true,
        status: 'ready',
        message: `已读取 ${all.size} 件在售商品`,
      });
      return this.state;
    } catch (e) {
      this.update({
        status: this.controller?.signal.aborted ? 'cancelled' : 'error',
        message: (e as Error).message,
      });
      return this.state;
    } finally {
      this.controller = undefined;
    }
  }

  /** 针对淘宝/天猫编辑页的虚拟滚动 SKU 表，分步滚动采集并按规格去重汇总全部行。 */
  private async collectAllVisibleSkuRows(
    initialRows: TaobaoCollectedSku[],
  ): Promise<TaobaoCollectedSku[]> {
    const collected = new Map<string, TaobaoCollectedSku>();
    const addRows = (rows: TaobaoCollectedSku[]) => {
      for (const row of rows || []) {
        const key = skuIdentityKey(row);
        if (!key) continue;
        const prev = collected.get(key);
        if (!prev) {
          collected.set(key, {
            props: row.props || [],
            price: String(row.price ?? '').trim(),
            qty: String(row.qty ?? '').trim(),
            ...(row.code ? { code: String(row.code).trim() } : {}),
          });
        } else {
          if (!prev.price && row.price) prev.price = String(row.price).trim();
          if ((!prev.qty || prev.qty === '0') && row.qty) prev.qty = String(row.qty).trim();
          if (!prev.code && row.code) prev.code = String(row.code).trim();
        }
      }
    };
    addRows(initialRows);
    try {
      const firstRaw = await this.bridge.eval<string>(READ_VISIBLE_SKU_SLICE);
      const first = JSON.parse(firstRaw || '{}') as {
        rows?: TaobaoCollectedSku[];
        scroll?: { top: number; height: number; client: number } | null;
      };
      addRows(first.rows || []);
      if (!first.scroll || first.scroll.height <= first.scroll.client + 8) {
        return collected.size ? [...collected.values()] : initialRows;
      }
      let top = first.scroll.top;
      const step = Math.max(180, Math.floor(first.scroll.client * 0.75));
      for (let i = 0; i < 40; i += 1) {
        this.guard();
        const nextTop = top + step;
        const moved = await this.bridge.eval<boolean>(STEP_SKU_SCROLL(nextTop));
        if (!moved) break;
        await delay(120);
        const sliceRaw = await this.bridge.eval<string>(READ_VISIBLE_SKU_SLICE);
        const slice = JSON.parse(sliceRaw || '{}') as {
          rows?: TaobaoCollectedSku[];
          scroll?: { top: number; height: number; client: number } | null;
        };
        addRows(slice.rows || []);
        if (!slice.scroll) break;
        if (
          slice.scroll.top <= top ||
          slice.scroll.top + slice.scroll.client >= slice.scroll.height - 2
        ) {
          break;
        }
        top = slice.scroll.top;
      }
      await this.bridge.eval<boolean>(STEP_SKU_SCROLL(0)).catch(() => false);
    } catch {
      /* 虚拟滚动扫描失败不影响已读取到的初始 SKU 与网络抓包合并 */
    }
    return collected.size ? [...collected.values()] : initialRows;
  }

  /** 下载图片并转成 JPEG，登记为可嵌入 Excel 的资产。 */
  private async fetchImage(
    url: string,
    name: string,
    assetsDir: string,
  ): Promise<{ name: string; asset: Awaited<ReturnType<typeof saveImage>> } | null> {
    const original = normalizeTaobaoImageUrl(url);
    if (!original) return null;
    let bytes: Buffer;
    try {
      const res = await fetch(original, {
        headers: { Referer: 'https://myseller.taobao.com/' },
      });
      if (!res.ok) return null;
      bytes = Buffer.from(await res.arrayBuffer());
    } catch {
      return null;
    }
    if (bytes.length > 20 * 1024 * 1024) return null;
    // WEBP → JPEG：页面 canvas 转码，避免给 Electron 引入原生图片库。
    let jpeg = bytes;
    if (bytes.subarray(8, 12).toString() === 'WEBP') {
      try {
        const dataUrl = await this.bridge.eval<string>(TO_JPEG(bytes.toString('base64')), 60000);
        jpeg = Buffer.from(String(dataUrl).split(',')[1] || '', 'base64');
      } catch {
        return null;
      }
    }
    const file = path.join(assetsDir, `${randomUUID()}.jpg`);
    await fs.writeFile(file, jpeg, { mode: 0o600 });
    const asset = await saveImage(file, assetsDir);
    await fs.rm(file, { force: true });
    return { name, asset };
  }

  /** 打开编辑页把一个商品抽成 Product（方案 B：CDP 网络抓包 + DOM 融合 + 跨平台错误自动回退 + 单规格兜底）。 */
  private async readGoods(goods: ShopGoods, assetsDir: string) {
    this.guard();
    const candidates = buildTaobaoEditCandidates(goods.goodsId, {
      editUrl: goods.editUrl,
      preferredEditUrl: this.preferredEditUrl,
      shopChannel: this.shopChannel,
    });
    let domRaw: Record<string, any> | null = null;
    let lastPageError = '';
    let prevFailedUrl = '';

    for (let index = 0; index < candidates.length; index += 1) {
      const candidateUrl = candidates[index];
      const hasMore = index < candidates.length - 1;
      const waitTimeout = index === 0 || !hasMore ? 20000 : 15000;
      this.guard();
      await this.bridge.call('network', { cmd: 'start' }).catch(() => {});
      const navStartedAt = Date.now();
      await this.bridge.navigate(candidateUrl);

      let loaded: Record<string, any> | null = null;
      try {
        loaded = await this.bridge.wait<Record<string, any>>(
          async () => {
            this.guard();
            await this.bridge.eval<number>(DISMISS_POPUPS).catch(() => 0);
            const value = await this.bridge.eval<string>(READ_ITEM);
            try {
              const p = JSON.parse(value || '{}');
              if (p.title) return p;
              const pageError =
                typeof p.pageError === 'string' && p.pageError.trim()
                  ? p.pageError.trim()
                  : detectTaobaoEditPageError(p.bodyText || '');
              const pageUrl = typeof p.pageUrl === 'string' ? p.pageUrl : '';
              const staleError =
                !!prevFailedUrl && pageUrl === prevFailedUrl && Date.now() - navStartedAt < 1500;
              if (pageError && !staleError) {
                return { __pageError: pageError, pageUrl };
              }
            } catch {
              /* ignore */
            }
            const net = await this.captureNetworkItem(goods.goodsId);
            if (net?.title) return { ...net, __fromNetwork: true };
            return false;
          },
          waitTimeout,
          '商品编辑页未加载',
        );
      } catch (e) {
        this.guard();
        const isTimeout =
          (e instanceof ExecutionError && e.code === 'page_timeout') ||
          (e instanceof Error && e.message === '商品编辑页未加载');
        if (!isTimeout || !hasMore) {
          throw isTimeout && lastPageError ? Error(`商品编辑页未加载（${lastPageError}）`) : e;
        }
        prevFailedUrl = candidateUrl;
        continue;
      }

      if (loaded?.__pageError) {
        lastPageError = String(loaded.__pageError);
        prevFailedUrl = String(loaded.pageUrl || candidateUrl);
        if (hasMore) continue;
        throw Error(`商品编辑页未加载（${lastPageError}）`);
      }

      domRaw = loaded;
      const workingUrl = normalizeTaobaoEditUrl(String(loaded?.pageUrl || '')) || candidateUrl;
      this.preferredEditUrl = workingUrl;
      const detectedChannel = detectTaobaoShopChannel(workingUrl);
      if (detectedChannel) this.shopChannel = detectedChannel;
      break;
    }

    if (!domRaw) {
      throw Error(lastPageError ? `商品编辑页未加载（${lastPageError}）` : '商品编辑页未加载');
    }
    const domSkus = domRaw.__fromNetwork
      ? ((domRaw.skus || []) as TaobaoCollectedSku[])
      : await this.collectAllVisibleSkuRows((domRaw.skus || []) as TaobaoCollectedSku[]);
    const netRaw = domRaw.__fromNetwork ? domRaw : await this.captureNetworkItem(goods.goodsId);
    const mergedSkus = mergeTaobaoCollectedSkus(
      domSkus,
      (netRaw?.skus || []) as TaobaoCollectedSku[],
    );
    const raw: Record<string, any> = {
      ...domRaw,
      title: domRaw.title || netRaw?.title || goods.title,
      code: domRaw.code || netRaw?.code || '',
      outerId: domRaw.outerId || netRaw?.outerId || '',
      category: domRaw.category || netRaw?.category || '',
      brand: domRaw.brand || netRaw?.brand || '',
      price: domRaw.price || netRaw?.price || goods.price || '',
      quantity: domRaw.quantity || netRaw?.quantity || '',
      main: (domRaw.main?.length ? domRaw.main : netRaw?.main) || [],
      detail: (domRaw.detail?.length ? domRaw.detail : netRaw?.detail) || [],
      threeToFour: domRaw.threeToFour || [],
      whiteBg: domRaw.whiteBg || [],
      skus: mergedSkus,
    };

    const warnings: string[] = [];
    const category = String(raw.category || '')
      .replace(/当前类目/g, '')
      .replace(/切换类目/g, '')
      .trim()
      .replace(/\s*>>\s*/g, ' > ');
    if (!category) warnings.push('类目未读取，导入后须补充');
    const parsedOrigin = raw.location as { province?: string; city?: string } | null;
    const province = parsedOrigin?.province || '广东';
    const city = parsedOrigin?.city || '深圳';
    if (!parsedOrigin) warnings.push('发货地未读取，已填默认「广东/深圳」，导入后须核对');

    const SHELF = ['立刻上架', '定时上架', '放入仓库'];
    const DELIVERY = ['今日发', '48小时', '大于48小时'];
    const EXTRACT = ['电子交易凭证', '邮寄'];
    const pick = (index: unknown, table: string[], fallback: string, label: string) => {
      if (typeof index === 'number' && table[index]) return table[index];
      warnings.push(`${label}未读取，已填默认「${fallback}」，导入后须核对`);
      return fallback;
    };
    const shelfTime = pick(raw.shelfTime, SHELF, '放入仓库', '上架时间');
    const deliveryTime = pick(raw.deliveryTime, DELIVERY, '48小时', '发货时间');
    const extractWay = pick(raw.extractWay, EXTRACT, '邮寄', '提取方式');

    const parsedSkus = (
      raw.skus as { props?: string[]; price?: string; qty?: string; code?: string }[]
    ).map((sku) => ({
      spec: (sku.props || []).join(' / ') || '默认规格',
      group: '',
      single: String(sku.price || ''),
      stock: String(sku.qty || '0'),
      code: String(sku.code || ''),
      image: '',
      options: (sku.props || []).map((value, i) => ({
        name: i === 0 ? '颜色' : `规格${i + 1}`,
        value,
      })),
    }));

    // 单规格（一口价）兜底：编辑页没有多规格表时，用一口价与总库存构造默认 SKU。
    if (!parsedSkus.length && raw.price) {
      const cleanPrice = String(raw.price).replace(/[^\d.]/g, '');
      if (cleanPrice) {
        parsedSkus.push({
          spec: '默认规格',
          group: '',
          single: cleanPrice,
          stock: String(raw.quantity || '0').replace(/[^\d]/g, '') || '0',
          code: String(raw.outerId || ''),
          image: '',
          options: [{ name: '规格', value: '默认规格' }],
        });
      }
    }

    const product: Product = {
      id: randomUUID(),
      code: String(raw.code || goods.goodsId),
      outerId: String(raw.outerId || ''),
      title: String(raw.title || goods.title),
      category,
      brand: String(raw.brand || ''),
      material: '',
      audience: '',
      foldable: '',
      reference: '',
      skuCode: '',
      discount: '',
      shipping: '',
      freight: '',
      expectedShop: '',
      demo: false,
      source: `淘宝采集：${this.shop!.name}；商品ID ${goods.goodsId}`,
      templateFormat: '淘宝运营模板 v4',
      skus: parsedSkus,
      main: [],
      detail: [],
      threeToFour: [],
      whiteBg: [],
      usp: [],
      images: {},
      attributes: [],
      taobao: {
        originProvince: province,
        originCity: city,
        extractWay,
        freightBearer: '卖家承担',
        deliveryTime,
        shelfTime,
        auctionPoint: /^\d+(\.\d)?$/.test(String(raw.auctionPoint || ''))
          ? String(raw.auctionPoint)
          : '0.5',
      },
    };

    const mainCandidates = raw.main?.length
      ? (raw.main as string[])
      : goods.thumbnail
        ? [goods.thumbnail]
        : [];
    const plan: [
      keyof Pick<Product, 'main' | 'detail' | 'threeToFour' | 'whiteBg'>,
      string[],
      string,
    ][] = [
      ['main', mainCandidates, '1:1主图'],
      ['detail', raw.detail as string[], '详情图'],
      ['threeToFour', raw.threeToFour as string[], '3:4主图'],
      ['whiteBg', raw.whiteBg as string[], '白底图'],
    ];
    for (const [key, urls, label] of plan) {
      const limit = key === 'detail' ? 20 : key === 'main' ? 5 : 1;
      for (const [i, url] of (urls || []).slice(0, limit).entries()) {
        this.update({ message: `正在下载「${product.title.slice(0, 12)}…」的${label} ${i + 1}` });
        const saved = await this.fetchImage(url, `${key}-${i + 1}.jpg`, assetsDir);
        if (!saved) {
          warnings.push(`${label}第 ${i + 1} 张下载失败`);
          continue;
        }
        product.images[saved.name] = { ...saved.asset, name: saved.name };
        (product[key] as string[]).push(saved.name);
      }
    }
    if (!product.main.length) throw Error('该商品没有读到 1:1 主图，未导出');
    if (!product.skus.length) throw Error('该商品没有读到 SKU，未导出');
    return { product, warnings };
  }

  /** 供 MCP 隔离通道读取单件淘宝/天猫在售商品完整详情，不影响桌面采集页状态。 */
  async readDetail(
    shop: Shop,
    goodsId: string,
    assetsDir: string,
  ): Promise<{ product: Product; warnings: string[] }> {
    this.begin();
    if (this.shop?.id !== shop.id) {
      this.shopChannel = '';
      this.preferredEditUrl = '';
    }
    this.shop = { ...shop };
    try {
      await fs.mkdir(assetsDir, { recursive: true, mode: 0o700 });
      await this.login(shop);
      const found: ShopGoods = this.state.goods.find((item) => item.goodsId === goodsId) || {
        goodsId,
        title: '',
        thumbnail: '',
        price: '',
      };
      return await this.readGoods(found, assetsDir);
    } finally {
      this.controller = undefined;
    }
  }

  async export(ids: string[], destination: string) {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 50 ||
      ids.some((id) => typeof id !== 'string') ||
      new Set(ids).size !== ids.length
    )
      throw Error('请选择 1 至 50 件商品导出');
    const goods = ids.map((id) => this.state.goods.find((g) => g.goodsId === id));
    if (!this.shop || goods.some((g) => !g)) throw Error('所选商品不在当前店铺列表，请重新读取');
    this.begin();
    this.update({
      status: 'exporting',
      exportIds: [...ids],
      completed: 0,
      total: ids.length,
      outputPath: undefined,
      message: '正在核对来源店铺',
      goods: this.state.goods.map((g) =>
        ids.includes(g.goodsId) ? { ...g, status: 'waiting', message: '' } : g,
      ),
    });
    let assetsDir = '';
    let outputTemporary = '';
    const zip = new JSZip();
    const report = [
      `来源店铺：${this.shop.name}`,
      `采集时间：${new Date().toISOString()}`,
      '库存保留逐规格实际读取值；未读取字段需在导入后核对。',
    ];
    const mark = (id: string, status: ShopGoods['status'], message: string) =>
      this.update({
        goods: this.state.goods.map((g) => (g.goodsId === id ? { ...g, status, message } : g)),
      });
    let success = 0;
    let single: Buffer | undefined;
    let size = 0;
    try {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      assetsDir = await fs.mkdtemp(path.join(this.directory, 'collection-'));
      await this.login(this.shop);
      for (const g of goods as ShopGoods[]) {
        this.guard();
        mark(g.goodsId, 'reading', '正在读取规格和图片');
        try {
          const { product, warnings } = await this.readGoods(g, assetsDir);
          this.guard();
          const bytes = await exportProductWorkbook(product, this.template, assetsDir);
          if (size + bytes.length > 500 * 1024 * 1024)
            throw Error('本次导出总大小超过 500MB，请减少勾选商品');
          size += bytes.length;
          success += 1;
          single = bytes;
          zip.file(
            `${g.goodsId}-${g.title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 40)}.xlsx`,
            bytes,
          );
          const message = warnings.length
            ? `已生成 Excel；${warnings.slice(0, 3).join('；')}`
            : '已生成含图 Excel';
          mark(g.goodsId, 'done', message);
          report.push(`${g.goodsId} ${g.title}：${message}`);
        } catch (e) {
          const message = (e as Error).message;
          mark(g.goodsId, 'failed', message);
          report.push(`${g.goodsId} ${g.title}：失败，${message}`);
        }
        this.update({ completed: this.state.completed + 1 });
      }
      this.guard();
      if (!success) throw Error('所选商品均未导出，请查看每件商品的失败原因');
      zip.file('导出结果.txt', report.join('\r\n'));
      const bytes =
        ids.length === 1
          ? single!
          : await zip.generateAsync({
              type: 'nodebuffer',
              compression: 'DEFLATE',
              compressionOptions: { level: 1 },
            });
      outputTemporary = `${destination}.${randomUUID()}.tmp`;
      await fs.writeFile(outputTemporary, bytes, { flag: 'wx', mode: 0o600 });
      await fs.rename(outputTemporary, destination);
      outputTemporary = '';
      const failed = ids.length - success;
      this.update({
        status: 'done',
        outputPath: destination,
        message: `已导出 ${success} 件商品${failed ? `，${failed} 件失败，可单独重试` : ''}`,
      });
      return this.state;
    } catch (e) {
      this.update({
        status: this.controller?.signal.aborted ? 'cancelled' : 'error',
        message: (e as Error).message,
      });
      return this.state;
    } finally {
      if (outputTemporary) await fs.rm(outputTemporary, { force: true }).catch(() => {});
      if (assetsDir) await fs.rm(assetsDir, { recursive: true, force: true }).catch(() => {});
      this.controller = undefined;
    }
  }
}
