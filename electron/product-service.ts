import { Store } from './store';
import fs from 'node:fs';
import path from 'node:path';
import { auditImages } from '../src/product-checks';
import { safeImageName } from '../src/domain';
import { RIM_OPTIONS } from '../src/pdd-rim';
import type { Asset, Product } from '../src/types';
const uuid = /^[a-f0-9-]{36}$/i;
/** 抖店的 sale/fields 是嵌套节点：只接受纯对象，数组和类实例一律拒绝。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
export function sanitizeProducts(
  store: Store,
  input: unknown,
  incomingAssets: Asset[] = [],
): Product[] {
  if (!Array.isArray(input) || !input.length || input.length > 200)
    throw new Error('商品资料数量不正确');
  const assets = new Map([...store.all<Asset>('assets'), ...incomingAssets].map((a) => [a.id, a]));
  const ids = new Set<string>();
  const codes = new Set<string>();
  return input.map((raw) => {
    if (!raw || typeof raw !== 'object' || !uuid.test(raw.id) || ids.has(raw.id))
      throw new Error('商品标识无效或重复');
    ids.add(raw.id);
    const p = { id: raw.id, images: {} } as Product;
    for (const key of [
      'code',
      'title',
      'category',
      'brand',
      'material',
      'audience',
      'foldable',
      'reference',
      'skuCode',
      'discount',
      'shipping',
      'freight',
      'expectedShop',
      'source',
      'templateFormat',
    ] as const) {
      // 抖店/淘宝模板没有拼多多那几列（材质、适用人群、是否可折叠…），缺列按空串存，
      // 不能因为「这个平台用不到」就整份商品保存失败。
      if (raw[key] === undefined || raw[key] === null) {
        p[key] = '';
        continue;
      }
      if (typeof raw[key] !== 'string' || raw[key].length > 2000)
        throw new Error(`商品字段「${key}」内容不正确`);
      p[key] = raw[key].trim();
    }
    // 抖店专属字段：导购短标题、价格库存覆盖、表单节点覆盖。
    if (raw.shortTitle !== undefined) {
      if (typeof raw.shortTitle !== 'string' || raw.shortTitle.length > 30)
        throw new Error('导购短标题不能超过 30 字');
      p.shortTitle = raw.shortTitle.trim();
    }
    if (raw.sale !== undefined) {
      if (!isPlainObject(raw.sale)) throw new Error('抖店价格库存设置不正确');
      const entries = Object.entries(raw.sale).map(([key, value]) => {
        if (
          value !== undefined &&
          typeof value !== 'string' &&
          typeof value !== 'number' &&
          typeof value !== 'boolean'
        )
          throw new Error('抖店价格库存设置只能包含字符串、数字或布尔值');
        if (typeof value === 'number' && !Number.isFinite(value))
          throw new Error('抖店价格库存设置中的数字必须有限');
        return [key, value] as const;
      });
      p.sale = Object.fromEntries(entries);
    }
    if (raw.fields !== undefined) {
      if (!isPlainObject(raw.fields)) throw new Error('抖店字段设置不正确');
      p.fields = { ...raw.fields };
    }
    if (!p.code || p.code.length > 100 || codes.has(p.code))
      throw new Error('商品编码须填写且不能重复');
    codes.add(p.code);
    const previous = store.all<Product>('products').find((existing) => existing.id === p.id);
    if (previous?.collectionSource) p.collectionSource = previous.collectionSource;
    if (previous && previous.savedAt !== raw.savedAt)
      throw new Error(`商品 ${p.code} 已被更新，请关闭后重新导入或打开资料，核对最新版再保存`);
    if (
      store
        .all<Product>('products')
        .some((existing) => existing.code === p.code && existing.id !== p.id)
    )
      throw new Error(`商品编码 ${p.code} 已存在，请编辑原商品`);
    if (!Array.isArray(raw.skus) || raw.skus.length > 100) throw new Error('商品规格数量不正确');
    p.skus = raw.skus.map((sku: Record<string, unknown>, index: number) => {
      const s: Record<string, string> = {};
      for (const key of ['spec', 'group', 'single', 'stock']) {
        if (typeof sku[key] !== 'string' || sku[key].length > 200)
          throw new Error('规格字段内容不正确');
        s[key] = sku[key].trim();
      }
      for (const key of ['code', 'image']) {
        const value = sku[key] ?? '';
        if (typeof value !== 'string' || value.length > 250)
          throw new Error('规格编码或图片字段不正确');
        s[key] = value.trim();
      }
      if (s.image && !safeImageName(s.image)) throw new Error('规格图片文件名无效');
      if (sku.rim != null) {
        if (
          typeof sku.rim !== 'string' ||
          sku.rim.length > 50 ||
          (sku.rim.trim() && !RIM_OPTIONS.includes(sku.rim.trim()))
        )
          throw new Error(`第 ${index + 1} 行规格的轮辋直径不在后台选项里`);
        if (sku.rim.trim()) s.rim = sku.rim.trim();
      }
      const options = sku.options ?? [];
      if (!Array.isArray(options) || options.length > 2) throw new Error('最多两种规格类型');
      const sanitizedOptions = options.map((o) => {
        if (
          !o ||
          typeof o.name !== 'string' ||
          typeof o.value !== 'string' ||
          o.name.length > 50 ||
          o.value.length > 100
        )
          throw new Error('规格类型或值不正确');
        return { name: o.name.trim(), value: o.value.trim() };
      });
      return { ...s, options: sanitizedOptions } as Product['skus'][number];
    });
    if (
      raw.attributes !== undefined &&
      (!Array.isArray(raw.attributes) || raw.attributes.length > 50)
    )
      throw new Error('类目属性格式不正确');
    p.attributes = (raw.attributes || []).map((a: any) => {
      if (
        !a ||
        typeof a.name !== 'string' ||
        typeof a.value !== 'string' ||
        a.name.length > 100 ||
        a.value.length > 500
      )
        throw new Error('类目属性内容不正确');
      return { name: a.name.trim(), value: a.value.trim(), required: a.required === true };
    });
    if (raw.services != null && (typeof raw.services !== 'object' || Array.isArray(raw.services)))
      throw new Error('服务与承诺设置不正确');
    // 缺省就是「未读取」：不能默认填成「否」，否则运营以为是自己填的。
    const services = { sevenDay: '', invoice: '', authenticity: '', ...raw.services };
    p.services = { sevenDay: '', invoice: '', authenticity: '' };
    const serviceLabels: Record<string, string> = {
      sevenDay: '7天无理由退货',
      invoice: '正品发票',
      authenticity: '假一赔十',
    };
    for (const key of ['sevenDay', 'invoice', 'authenticity'] as const) {
      // 留空是合法值（表示「按类目规则取默认」）。以前只允许拼多多采集来源留空，
      // 于是普通 Excel 里空着这三项能导入却存不进去，保存一步才报错。
      if (services[key] !== '' && !['是', '否', '按平台规则'].includes(services[key]))
        throw new Error(`服务与承诺设置不正确：${serviceLabels[key]}`);
      p.services[key] = services[key];
    }
    // 抖店到店安装：模板 ID 与模板名只能二选一，缺省表示「没开到店安装」。
    if ((raw.services as { storeInstallation?: unknown } | null | undefined)?.storeInstallation != null) {
      const storeInstallation = (raw.services as { storeInstallation: unknown }).storeInstallation;
      if (!isPlainObject(storeInstallation)) throw new Error('抖店到店安装模板不正确');
      const id = typeof storeInstallation.templateId === 'string' ? storeInstallation.templateId.trim() : '';
      const name =
        typeof storeInstallation.templateName === 'string' ? storeInstallation.templateName.trim() : '';
      if ((id && id.length > 200) || (name && name.length > 200))
        throw new Error('抖店到店安装模板 ID 或名称须为不超过 200 字的字符串');
      if (Boolean(id) === Boolean(name)) throw new Error('抖店到店安装模板 ID 或名称只能填写一个');
      p.services.storeInstallation = id ? { templateId: id } : { templateName: name };
    }
    for (const key of ['main', 'detail'] as const) {
      if (
        !Array.isArray(raw[key]) ||
        raw[key].length > 60 ||
        raw[key].some((name: unknown) => !safeImageName(name))
      )
        throw new Error('图片文件名无效');
      p[key] = [...raw[key]];
      for (const name of p[key]) {
        const id = raw.images?.[name]?.id;
        if (id && assets.has(id)) p.images[name] = { ...assets.get(id)!, name };
      }
    }
    for (const sku of p.skus)
      if (sku.image) {
        const id = raw.images?.[sku.image]?.id;
        if (id && assets.has(id)) p.images[sku.image] = { ...assets.get(id)!, name: sku.image };
      }
    // 到店安装、淘宝发品设置与淘宝专有图片位都必须原样存回，
    // 否则用户保存一次资料就要重新勾一次到店安装、重填一次轮辋直径。
    if (raw.install != null) {
      const install = raw.install as Record<string, unknown>;
      if (
        typeof install !== 'object' ||
        Array.isArray(install) ||
        (install.delivery !== 'store' && install.delivery !== 'home') ||
        typeof install.template !== 'string' ||
        install.template.length > 200
      )
        throw new Error('到店安装设置不正确');
      p.install = {
        delivery: install.delivery as 'store' | 'home',
        template: install.template.trim(),
      };
    }
    if (raw.taobao != null) {
      const taobao = raw.taobao as Record<string, unknown>;
      if (typeof taobao !== 'object' || Array.isArray(taobao))
        throw new Error('淘宝发品设置不正确');
      const listing: Record<string, string> = {};
      for (const key of [
        'originProvince',
        'originCity',
        'extractWay',
        'freightBearer',
        'deliveryTime',
        'shelfTime',
        'auctionPoint',
      ] as const) {
        const value = taobao[key] ?? '';
        if (typeof value !== 'string' || value.length > 200) throw new Error('淘宝发品设置不正确');
        listing[key] = value.trim();
      }
      p.taobao = listing as NonNullable<Product['taobao']>;
    }
    for (const key of ['threeToFour', 'whiteBg', 'usp'] as const) {
      if (raw[key] === undefined) continue;
      const names = raw[key];
      if (!Array.isArray(names) || names.some((name: unknown) => !safeImageName(name)))
        throw new Error('图片文件名无效');
      p[key] = [...(names as string[])];
    }
    if (typeof raw.outerId === 'string' && raw.outerId.length <= 200)
      p.outerId = raw.outerId.trim();
    p.demo = raw.demo === true;
    p.demoDeclared = raw.demoDeclared === true;
    p.savedAt = new Date().toISOString();
    return p;
  });
}

export function saveCollectedProduct(
  store: Store,
  product: Product,
  source: NonNullable<Product['collectionSource']>,
  temporary: string,
  directory: string,
) {
  const assets = [...new Map(Object.values(product.images).map((a) => [a.id, a])).values()];
  const [saved] = sanitizeProducts(store, [product], assets);
  const issues = auditImages(saved);
  if (issues.length) throw Error(issues.join('；'));
  saved.collectionSource = source;
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const created: string[] = [];
  try {
    for (const asset of assets) {
      if (!/^[a-f0-9]{64}$/.test(asset.id)) throw Error('采集图片标识无效');
      const target = path.join(directory, asset.id);
      try {
        fs.copyFileSync(path.join(temporary, asset.id), target, fs.constants.COPYFILE_EXCL);
        created.push(target);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    store.saveProducts([saved], assets);
  } catch (error) {
    const known = new Set(store.all<Asset>('assets').map((a) => a.id));
    for (const target of created)
      if (!known.has(path.basename(target))) fs.rmSync(target, { force: true });
    throw error;
  }
}
