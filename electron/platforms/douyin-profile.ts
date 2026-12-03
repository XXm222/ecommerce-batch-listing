import fs from 'node:fs';
import path from 'node:path';
import { normalizeCategoryText, resolveCategoryMapping } from './douyin-category';

// ============================================================================
// 抖店「接口 / site 模式」的可配置项
//   原则：凡是平台可能会改的、店铺之间可能不同的、可能引来「白建一条草稿」的，
//   全部从这里读，代码里不留魔法值。缺省值 = 实测通过的那一套（见文档 44/46/47/48/50/51）。
//   放哪儿：<userData>/douyin/profile.json（全平台）+ <userData>/douyin/shops/<shopId>.json（单店铺覆盖）
// ============================================================================

export interface DouyinProfile {
  version: 1;
  identity: {
    /** 只在这个 origin 上发请求（页面校验） */
    origin: string;
    /** 页头出现这些词就认为已登录 */
    loggedInText: string[];
    /** 页面出现这些词就认为还在登录页 */
    loginPageText: string[];
    /** 是否要求页面上出现店铺名（子账号店铺名可能显示为「xxx:子账号」） */
    requireShopName: boolean;
  };
  endpoints: {
    home: string;
    /** {leaf} 会被替换成类目叶子 id */
    schema: string;
    /** {cid} 会被替换成父级 id，从 '0' 开始逐级下钻 */
    categories: string;
    templates: string;
    create: string;
    update: string;
    /** {id} 会被替换成商品编号 */
    detail: string;
    upload: string;
    /** 草稿箱列表（{page}/{size} 占位），用于删除前核对 */
    draftList: string;
    /** 删除草稿（POST，body 为 product_ids[]=…） */
    deleteDraft: string;
    /** 只读体检接口：站点「填写检查」按钮打的就是它，code 0 = 必填齐了 */
    asyncCheck?: string;
  };
  meta: {
    tokenCookie: string;
    csrfCookie: string;
    bid: string;
    appid: number;
    /**
     * _lid：站点请求里那个 12 位数字日志号。
     * 'numeric12' 现生成 12 位数字（与站点一致，实测过风控）；
     * 'timestamp' 毫秒时间戳（16 位，实测会被判「非官方途径」）；
     * 'empty' 不带这个参数。
     */
    lidMode: 'numeric12' | 'timestamp' | 'empty';
    /** 站点自己会带的请求头（X-TT-From-* 等），少一个都可能被风控拦 */
    requestHeaders: Record<string, string>;
    /**
     * 保存签名 request_extra._aToken：由页面自己的 ffa-goods 模块现算（不自己造密文）。
     * chunkKey 是页面全局的那个 webpack chunk 名；站点升级会改版本号，所以这里写**前缀**
     * （以 ':' 结尾就按 startsWith 匹配，例如 '@ecom-mcenter/ffa-goods:'）。
     * moduleHint 是模块 id；它也会随包升级变，取不到时由代码按原型探测兜底。
     */
    signature: {
      enabled: boolean;
      /** true：算不出签名就报错停手（保存这类不可回滚的动作建议 true） */
      required: boolean;
      chunkKey: string;
      moduleHint: string;
      /** 直接通道下页面刚打开、运行时还没挂载时，最多等多久再判失败 */
      waitMs: number;
    };
  };
  upload: {
    /** multipart 字段名模板，{i} 从 0 开始 */
    fieldName: string;
    extra: Record<string, unknown>;
    pngExt: string[];
    jpgExt: string[];
  };
  category: {
    /** 类目路径分隔符（运营模板用 '>'） */
    separator: string;
    /** 固定叶子 id：兼容旧配置；有路径时仍必须校验它等于实时解析的叶子。 */
    pinnedLeafId: string;
    /** 逐级下钻时是否要求名称完全一致（false = 忽略大小写与空格） */
    exactName: boolean;
    /**
     * 运营 Excel 路径到抖店店铺真实类目的映射。
     * sourcePath 精确匹配原始资料路径；targetPath 必须逐级在当前店铺类目树中验证；
     * expectedLeafId 只是二次校验，绝不替代实时类目树查询。
     */
    mappings: Array<{
      sourcePath: string;
      targetPath: string[];
      expectedLeafId?: string;
      plugin?: 'generic' | 'tire';
    }>;
  };
  title: {
    min: number;
    max: number;
    shortMax: number;
    prefix: string;
    suffix: string;
  };
  images: {
    minMain: number;
    maxMain: number;
    descriptionWrap: string;
  };
  attributes: {
    match: 'exact' | 'contains';
    /** 自由文本属性的 value_id */
    textValueId: string;
    /** 这些属性名直接跳过（不认识的类目遗留字段） */
    ignoreLabels: string[];
    /**
     * 是否允许「从标题/规格串自动补属性」（型号/规格/扁平比/轮网直径/负荷指数/速度级别）。
     * 人工填的值永远优先；关掉它 = 只认 Excel 里写死的属性。
     */
    derive: boolean;
    /**
     * 品牌业务 ID 的显式兜底：schema 没给候选（例如 3C 类目）时，用这里配的 value_id 写入。
     * 只能是运营自己从后台/接口确认过的数字 ID；留空 = 保持「候选为空就停手」的默认行为。
     */
    brandValueId: string;
  };
  sku: {
    /** 规格维度上限（实测只验证过单维度；多维度需要矩阵展开，先卡住） */
    maxDims: number;
    /** SKU 数量上限（平台草稿上限 1000，留余量） */
    maxCount: number;
    /** 没有区分方式时用的规格名 */
    fallbackSpecName: string;
    /** 价格取哪个字段 */
    priceSource: 'group' | 'single';
    /** 价格小数位（抖店接受两位） */
    priceDecimals: number;
    /** 资料没填库存时的兜底值 */
    defaultStock: number;
    /** false = 库存 <= 0 直接拒绝建草稿（避免建出没法上架的草稿） */
    zeroStockAllowed: boolean;
    /** 到店安装 SKU 属性的 attribute_type */
    serviceAttributeType: number;
  };
  services: {
    /** 到店安装的权益码 */
    privilegeCode: string;
    /** 没指定模板时：first = 取列表第一个，none = 报错要求指定 */
    defaultTemplate: 'first' | 'none';
    /** 固定模板 id（内部参数，一般不填；填了就不再挑第一个） */
    templateId: string;
    /** 固定模板名（页面上能看见的名字，如「汽车堂到店安装」；优先于 templateId） */
    templateName: string;
    /**
     * Excel 里写的模板名在本店不存在时怎么办：
     *   fail  = 直接报错，列出本店可用模板名
     *   first = 改用本店第一个模板，并在进度里写明「本店没有 X，已改用 Y」
     * 换店铺搬商品（A 店导出、B 店导入）时各店模板名不同，默认走 first，
     * 但替换动作一定会写在进度里，不会静默换服务。
     */
    missingTemplate: 'fail' | 'first';
    /** SKU 属性兜底：first = 取每个属性第一个选项，none = 必须配置 */
    skuPropFallback: 'first' | 'none';
    /** 指定 SKU 属性值，key 是服务端 prop_id */
    skuProps: Record<string, string>;
    /** 「乘用车轮胎尺寸」这个 SKU 属性的 prop_id（按轮网自动分档时用） */
    sizeProp: string;
    /** 是否按每条 SKU 的规格串自动分尺寸档（15寸及以下/16-17寸/18-19寸/20寸及以上） */
    sizeByRim: boolean;
  };
  save: {
    /**
     * 保存通道：
     *   site   = 页面节点注入 + 站点自己 saveGoods（目前唯一能过 110102164 风控的姿势）
     *   direct = 手工 POST addWithSchema/editWithSchema（会被判「疑似非官方途径」）
     */
    mode: 'site' | 'direct';
    /**
     * direct 被风控（110102164）时自动回退到 site 模式再存一次。
     * 实测：body 形状补齐后 direct 能过（单条 3.6s，比 site 快约 8 倍），但风控是概率性的，
     * 所以保留回退，保证「要么存成、要么明确报错」，不会静默丢单。
     */
    fallbackSite: boolean;
    checkStatus: number;
    appid: number;
    /** schema.context.operation_list 的兜底值（站点实际发的是这个数组） */
    operationList: string[];
    /** feature.can_use_new_step_mode 的原样字符串（"true" / "false"） */
    newStepMode: string;
    /** feature.not_first_render 的原样字符串 */
    notFirstRender: string;
    /** feature.session_data 的原样字符串（是 JSON 的字符串形式，别改成对象） */
    sessionData: string;
    /**
     * 「7天无理由退货」= 是 时 after_sale.supply_day_return_selector 的 option_id。
     * 本店实测支持的是 '7-3'；换类目/换店要重跑一次探测。
     */
    sevenDayOptionId: string;
  };
  readback: {
    /** 标题比对取前 N 个字符 */
    compareChars: number;
    /** 这些商品状态算「已保存为草稿」 */
    draftStatus: number[];
    /** 必须有完整读回证据的字段名；空数组表示缺字段只记录 not_checked。 */
    requireDeepFields: string[];
  };
  /** site 模式（页面节点注入 + 站点自存）用到的全部锚点都在这一段 */
  site: {
    /** 新建商品页路径（拼在 identity.origin 后面） */
    createPath: string;
    /** 向导最多点几次「下一步」 */
    maxSteps: number;
    /**
     * 除 title/pic/category_properties/measure/spec/sku/freight 之外，还允许按同名节点注入的字段。
     * 别把整个 model 灌进去：多灌一个站点组件解析不了的字段，保存会回 `10013 组件数据解析失败`。
     */
    extraNodes: string[];
    /** 表单节点名（站点 schemaForm.children 的 key） */
    nodes: {
      title: string;
      pic: string;
      props: string;
      measure: string;
      spec: string;
      sku: string;
      freight: string;
      /** 详情图节点（富文本 HTML），不注入就只有站点自己按首图生成的那一张 */
      description: string;
      /** 导购短标题节点（实测 `short_product_name`，≤30 字） */
      shortTitle?: string;
    };
    /** DOM 锚点（按文案/占位符，不依赖哈希类名） */
    dom: {
      titleInput: string;
      imageInput: string;
      categoryChip: string;
      /** 「下一步」按钮文案 */
      nextButtonText: string;
      /** 主表单已出现的标志（底部按钮容器） */
      mainFormMarker: string;
      /** 「价格库存」tab 文案 */
      priceTabText: string;
      /** 「切换手动填写」按钮文案 */
      skuToggleText: string;
      /** 库存输入框 placeholder 片段 */
      stockPlaceholder: string;
      /** 「填写检查」按钮文案 */
      checkButtonText: string;
      /** 「保存草稿」按钮文案（主表单出现的标志） */
      saveButtonText: string;
    };
    /**
     * 商详图片（商品详情）：站点只认自己「上传图片」控件里的隐藏 input。
     * 实测写 description 节点会被「详情美化」覆盖，所以详情图必须走这条 DOM 通道。
     */
    detail: {
      enabled: boolean;
      /** 「图文信息」tab 文案 */
      tabText: string;
      /** 「上传图片」按钮文案（它所在容器里有 input[type=file]） */
      buttonText: string;
      /** 站点上限（实测商详图片 50 张） */
      max: number;
    };
    timeouts: {
      /** 等新建页打开 */
      navigate: number; /** 等类目推荐算出来（标题 + 主图到位后 7~20s） */
      category: number;
      /** 等向导翻页 */
      step: number;
      /** 等站点 saveGoods 的响应 */
      save: number;
    };
  };
}

export const DOUYIN_PROFILE_DEFAULTS: DouyinProfile = {
  version: 1,
  identity: {
    origin: 'https://fxg.jinritemai.com',
    loggedInText: ['退出', '切换店铺', '店铺管理', '商家后台'],
    loginPageText: ['手机登录', '邮箱登录', '扫码登录'],
    requireShopName: false,
  },
  endpoints: {
    home: 'https://fxg.jinritemai.com/ffa/mshop/home',
    schema: '/product/tproduct/getSchema?category_id={leaf}',
    categories: '/product/tproduct/getGoodsCategoryN?cid={cid}',
    templates: '/industry/industry_service/batch_get_available_template',
    create: '/product/tproduct/addWithSchema',
    update: '/product/tproduct/editWithSchema',
    detail: '/product/tproduct/previewDetail?product_id={id}',
    upload: '/product/img/batchupload?_bid=ffa_goods',
    draftList:
      '/product/tproduct/list?page={page}&pageSize={size}&is_drafting=1&draft_time_sort=desc&order_field=draft_time&not_for_sale_search_type=1&tab=draft&appid=1&_bid=ffa_goods',
    deleteDraft: '/product/tproduct/deleteDraft',
    asyncCheck: '/product/tproduct/asyncCheck',
  },
  meta: {
    tokenCookie: 'passport_csrf_token',
    csrfCookie: 'csrf_session_id',
    bid: 'ffa_goods',
    appid: 1,
    lidMode: 'numeric12',
    requestHeaders: {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json;charset=utf-8',
      'X-TT-From-Appid': 'ffa-goods',
      'X-TT-From-End': 'PC',
      'X-TT-From-Page': 'https://fxg.jinritemai.com/ffa/g/create',
      'X-TT-From-Version': '1.0.2.46',
    },
    signature: {
      enabled: true,
      required: true,
      // 前缀匹配（以 ':' 结尾）；站点升版只改后面的版本号，这里不用每次跟着改
      chunkKey: '@ecom-mcenter/ffa-goods:',
      // ffa-goods 里导出 goodsStore 类（类名 G，原型含 getSchema/prefetch）的那个模块 id
      moduleHint: '93250',
      waitMs: 20000,
    },
  },
  upload: {
    fieldName: 'image[{i}]',
    extra: { request_source: 'pc' },
    pngExt: ['.png'],
    jpgExt: ['.jpg', '.jpeg'],
  },
  category: {
    separator: '>',
    pinnedLeafId: '',
    exactName: true,
    mappings: [],
  },
  title: { min: 15, max: 60, shortMax: 30, prefix: '', suffix: '' },
  images: {
    minMain: 3,
    maxMain: 5,
    descriptionWrap: '<p><img src="{url}" style="max-width:100%;"/></p>',
  },
  attributes: { match: 'exact', textValueId: '0', ignoreLabels: [], derive: true, brandValueId: '' },
  sku: {
    maxDims: 1,
    maxCount: 1000,
    fallbackSpecName: '默认',
    priceSource: 'single',
    priceDecimals: 2,
    defaultStock: 0,
    zeroStockAllowed: true,
    serviceAttributeType: 4,
  },
  services: {
    privilegeCode: 'store_installation',
    defaultTemplate: 'first',
    templateId: '',
    templateName: '',
    missingTemplate: 'first',
    skuPropFallback: 'first',
    skuProps: {},
    // 乘用车轮胎尺寸：按每条 SKU 的轮网直径自动分四档（站点只接受这四个值名）
    sizeProp: '5663',
    sizeByRim: true,
  },
  save: {
    // 默认走 site（节点注入 + 站点自己 saveGoods）：实测稳定，且 SKU/属性/到店安装都能落库。
    // direct（手工 POST）在 body 形状补齐后能过、单条 3.6s 快约 8 倍，但风控是概率性的
    // （同一天里 5/5 过，之后又被 110102164 拦），所以只作为可选快通道，不设默认。
    mode: 'site',
    fallbackSite: true,
    checkStatus: 1,
    appid: 1,
    // 下面三个字符串是从站点真实保存请求里抄来的原值，别改成布尔/对象
    operationList: ['select_normal', 'normal'],
    newStepMode: 'true',
    notFirstRender: '1',
    sessionData: '{"stock_incr_mode":false,"only_update_stock":null}',
    // 7天无理由 = 是 时用的 option_id（本店实测 7-3 = 7天；换店要重探）
    sevenDayOptionId: '7-3',
  },
  readback: { compareChars: 12, draftStatus: [0], requireDeepFields: [] },
  site: {
    createPath: '/ffa/g/create',
    maxSteps: 3,
    extraNodes: [],
    nodes: {
      title: 'title',
      pic: 'pic',
      props: 'category_properties',
      measure: 'category_properties_measure_form',
      spec: 'spec_detail',
      sku: 'sku_detail',
      freight: 'freight_id',
      description: 'description',
    },
    dom: {
      titleInput: 'input[placeholder*="字符"]',
      imageInput: 'input[type=file][accept*="image"]',
      categoryChip: '[class*=categorySelector]',
      nextButtonText: '下一步',
      mainFormMarker: 'button',
      priceTabText: '价格库存',
      skuToggleText: '切换手动填写',
      stockPlaceholder: '请输入库存',
      checkButtonText: '填写检查',
      saveButtonText: '保存草稿',
    },
    detail: { enabled: true, tabText: '图文信息', buttonText: '上传图片', max: 50 },
    timeouts: { navigate: 30000, category: 90000, step: 40000, save: 120000 },
  },
};

export interface ProfileCheck {
  errors: string[];
  warnings: string[];
  notes: string[];
}

/**
 * 纯本地配置预览。
 * 它只说明当前店会命中哪一条映射，绝不把本地结果描述成平台已开通或可保存。
 */
export type DouyinCategoryMappingPreview = import('../../src/types').DouyinCategoryMappingPreview;

/** 只检查 profile 和来源类目；不得访问浏览器、网络、数据库或平台接口。 */
export function previewDouyinCategoryMapping(
  profile: DouyinProfile,
  sourcePath: unknown,
  sources: string[] = [],
  loadWarnings: string[] = [],
): DouyinCategoryMappingPreview {
  const checked = validateProfile(profile);
  const errors = [...loadWarnings, ...checked.errors];
  const warnings = [...checked.warnings];
  const loadedSources: Array<'global' | 'shop'> = [];
  for (const source of sources) {
    const file = path.basename(source);
    if (file === 'profile.json' && !loadedSources.includes('global')) loadedSources.push('global');
    if (/^[^/\\]+\.json$/.test(file) && file !== 'profile.json' && !loadedSources.includes('shop'))
      loadedSources.push('shop');
  }
  const wanted = normalizeCategoryText(sourcePath);
  if (!wanted) errors.push('来源类目不能为空');
  const resolved = wanted
    ? resolveCategoryMapping(wanted, profile.category.mappings)
    : { ok: false as const, reason: 'none' as const, candidates: [] };
  if (!resolved.ok && resolved.reason === 'many')
    errors.push(`来源类目映射不唯一：${resolved.candidates.join(' / ')}`);
  const mapping = resolved.ok ? resolved.mapping : undefined;
  const expectedLeafId = mapping?.expectedLeafId?.trim() || null;
  const pinnedLeafId = profile.category.pinnedLeafId.trim();
  if (expectedLeafId && pinnedLeafId && expectedLeafId !== pinnedLeafId)
    errors.push(`映射叶子 ${expectedLeafId} 与 category.pinnedLeafId ${pinnedLeafId} 冲突`);
  if (errors.length) return { status: 'invalid', sources: loadedSources, errors, warnings };
  if (!mapping) return { status: 'unmapped', sources: loadedSources, errors, warnings };
  return {
    status: 'mapped',
    sources: loadedSources,
    errors,
    warnings,
    mapping: {
      sourcePath: mapping.sourcePath,
      targetPath: [...mapping.targetPath],
      expectedLeafId,
      plugin: mapping.plugin || 'generic',
    },
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 深合并：对象递归合并，数组和标量整体覆盖（配置要能「只写想改的那几个」） */
export function mergeProfile<T>(base: T, patch: unknown): T {
  if (!isObject(patch)) return base;
  const out: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    const cur = out[k];
    if (isObject(cur) && isObject(v)) out[k] = mergeProfile(cur, v);
    else if (v !== undefined) out[k] = v;
  }
  return out as T;
}

export interface LoadedProfile {
  profile: DouyinProfile;
  /** 读了哪些文件（便于把「用的是哪份配置」写进日志） */
  sources: string[];
  warnings: string[];
}

/**
 * 读配置：先 defaults → 再全平台 profile.json → 再单店铺 <shopId>.json。
 * 文件不存在不算错（用缺省值）；JSON 坏了要报出来，不静默吞掉。
 */
export function loadDouyinProfile(directory: string, shopId?: string): LoadedProfile {
  let profile = DOUYIN_PROFILE_DEFAULTS;
  const sources: string[] = [];
  const warnings: string[] = [];
  const files = [path.join(directory, 'douyin', 'profile.json')];
  if (shopId) files.push(path.join(directory, 'douyin', 'shops', `${shopId}.json`));
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      warnings.push(`${path.basename(file)} 不是合法 JSON，已忽略：${String(e)}`);
      continue;
    }
    profile = mergeProfile(profile, raw);
    sources.push(file);
  }
  return { profile, sources, warnings };
}

/** 数值校验：所有「会白建一条草稿」的配置都在这里挡住 */
export function validateProfile(
  p: DouyinProfile,
  schema?: { model?: Record<string, unknown> },
): ProfileCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];

  if (p.version !== 1) errors.push(`profile.version 只支持 1，当前 ${String(p.version)}`);

  if (!/^https?:\/\//.test(p.identity.origin)) errors.push('identity.origin 必须是 http(s) 地址');
  if (!p.identity.loggedInText.length) errors.push('identity.loggedInText 为空，无法判断登录态');
  if (!p.identity.loginPageText.length)
    warnings.push('identity.loginPageText 为空，登录页可能被误判成后台');

  for (const [name, url] of Object.entries(p.endpoints)) {
    if (!url) errors.push(`endpoints.${name} 为空`);
    else if (!/^(\/|https?:\/\/)/.test(url))
      errors.push(`endpoints.${name} 必须以 / 或 http(s):// 开头：${url}`);
  }
  if (!p.meta.tokenCookie) errors.push('meta.tokenCookie 为空，取不到 __token');
  if (!Number.isInteger(p.meta.appid)) errors.push('meta.appid 必须是整数');
  if (!p.upload.fieldName.includes('{i}')) errors.push('upload.fieldName 必须含 {i} 占位符');
  for (const ext of [...p.upload.pngExt, ...p.upload.jpgExt])
    if (!ext.startsWith('.')) errors.push(`upload 扩展名要以点开头：${ext}`);

  if (p.title.min <= 0 || p.title.max <= p.title.min)
    errors.push(`title.min/max 不合理：${p.title.min}/${p.title.max}`);
  if (p.title.shortMax > p.title.max)
    warnings.push('title.shortMax 大于 title.max，短标题会被截断');

  if (p.images.minMain <= 0) errors.push('images.minMain 至少 1');
  if (p.images.maxMain < p.images.minMain)
    errors.push(`images.maxMain(${p.images.maxMain}) 小于 minMain(${p.images.minMain})`);
  if (!p.images.descriptionWrap.includes('{url}'))
    errors.push('images.descriptionWrap 必须含 {url}');

  if (!['exact', 'contains'].includes(p.attributes.match))
    errors.push('attributes.match 只能是 exact / contains');
  if (
    typeof p.attributes.brandValueId !== 'string' ||
    (p.attributes.brandValueId.trim() && !/^\d+$/.test(p.attributes.brandValueId.trim()))
  )
    errors.push('attributes.brandValueId 只能留空或填纯数字业务 ID（品牌选项的 value_id）');

  if (!Array.isArray(p.category.mappings)) {
    errors.push('category.mappings 必须是数组');
  } else {
    const mappingKeys = new Set<string>();
    p.category.mappings.forEach((mapping, index) => {
      const name = `category.mappings[${index}]`;
      if (!isObject(mapping)) {
        errors.push(`${name} 必须是对象`);
        return;
      }
      if (typeof mapping.sourcePath !== 'string') {
        errors.push(`${name}.sourcePath 必须是非空字符串`);
      }
      const source = normalizeCategoryText(mapping.sourcePath);
      if (!source) errors.push(`${name}.sourcePath 不能为空`);
      else if (mappingKeys.has(source)) errors.push(`${name} 与已有项存在重复 sourcePath：${mapping.sourcePath}`);
      else mappingKeys.add(source);
      if (!Array.isArray(mapping.targetPath) || !mapping.targetPath.length) {
        errors.push(`${name}.targetPath 必须是非空数组`);
      } else if (mapping.targetPath.some((part) => typeof part !== 'string' || !part.trim())) {
        errors.push(`${name}.targetPath 的每一段必须是非空字符串`);
      }
      if (mapping.expectedLeafId !== undefined) {
        if (
          typeof mapping.expectedLeafId !== 'string' ||
          !/^\d+$/.test(mapping.expectedLeafId.trim())
        )
          errors.push(`${name}.expectedLeafId 必须是非空数字字符串`);
      }
      if (mapping.plugin !== undefined && !['generic', 'tire'].includes(mapping.plugin))
        errors.push(`${name}.plugin 只能是 generic / tire`);
    });
  }

  if (!['group', 'single'].includes(p.sku.priceSource))
    errors.push('sku.priceSource 只能是 group / single');
  if (p.sku.priceDecimals < 0 || p.sku.priceDecimals > 2)
    warnings.push('sku.priceDecimals 超过 2，抖店只接受两位小数');
  if (p.sku.maxDims < 1) errors.push('sku.maxDims 至少 1');
  if (p.sku.maxCount <= 0) errors.push('sku.maxCount 必须为正');
  if (p.sku.defaultStock < 0) errors.push('sku.defaultStock 不能为负');
  if (!p.sku.zeroStockAllowed)
    notes.push('sku.zeroStockAllowed=false：库存 <=0 的 SKU 会被拒绝建草稿');

  if (!p.services.privilegeCode) errors.push('services.privilegeCode 为空');
  if (!['first', 'none'].includes(p.services.defaultTemplate))
    errors.push('services.defaultTemplate 只能是 first / none');
  if (!['first', 'fail'].includes(p.services.missingTemplate))
    errors.push('services.missingTemplate 只能是 first / fail');
  if (p.services.defaultTemplate === 'none' && !p.services.templateId && !p.services.templateName)
    errors.push(
      'services.defaultTemplate=none 时必须配置 services.templateName（页面上的模板名）或 templateId',
    );
  if (!['first', 'none'].includes(p.services.skuPropFallback))
    errors.push('services.skuPropFallback 只能是 first / none');
  if (p.services.sizeByRim && !p.services.sizeProp)
    errors.push('services.sizeByRim=true 时必须配置 services.sizeProp');
  if (p.services.sizeByRim && p.services.skuProps[p.services.sizeProp])
    notes.push(
      `services.skuProps 里也给了尺寸属性 ${p.services.sizeProp} 的固定值，按轮网自动分档会覆盖它（要固定就设 sizeByRim=false）`,
    );

  if (!['site', 'direct'].includes(p.save.mode)) errors.push('save.mode 只能是 site / direct');
  if (!Number.isInteger(p.save.appid)) errors.push('save.appid 必须是整数');
  if (!Number.isInteger(p.save.checkStatus)) errors.push('save.checkStatus 必须是整数');
  if (p.save.mode === 'direct')
    warnings.push('save.mode=direct：实测会被 110102164「疑似非官方途径」拦，只适合排查');

  if (!p.site.createPath.startsWith('/')) errors.push('site.createPath 必须以 / 开头');
  if (!p.site.nodes.title || !p.site.nodes.props || !p.site.nodes.sku)
    errors.push('site.nodes 缺关键节点名');
  if (!p.site.dom.titleInput || !p.site.dom.nextButtonText) errors.push('site.dom 缺关键锚点');
  if (p.site.timeouts.category < 20000)
    warnings.push('site.timeouts.category 太短，类目推荐要 7~20s');

  if (
    !Array.isArray(p.readback.requireDeepFields) ||
    p.readback.requireDeepFields.some((key) => typeof key !== 'string' || !key.trim())
  )
    errors.push('readback.requireDeepFields 必须是非空字段名组成的数组');
  if (p.readback.compareChars < 4) warnings.push('readback.compareChars 太小，标题比对可能误判');
  if (!p.readback.draftStatus.length)
    warnings.push('readback.draftStatus 为空，任何状态都算保存成功');

  // 有 schema 时做「平台真实约束」交叉核对：以服务端为准，配置与它冲突就报提醒
  const model = schema?.model;
  if (model) {
    const titleRules = ((model.title as Record<string, unknown> | undefined)?.rules || []) as {
      type?: string;
      value?: number;
    }[];
    const min = titleRules.find((r) => /min_length/.test(String(r.type)))?.value;
    const max = titleRules.find((r) => /max_length/.test(String(r.type)))?.value;
    if (typeof min === 'number' && p.title.min < min)
      warnings.push(`服务端要求标题至少 ${min} 字符，配置的 ${p.title.min} 更松，会被拦住`);
    if (typeof max === 'number' && p.title.max > max)
      warnings.push(`服务端要求标题最多 ${max} 字符，配置的 ${p.title.max} 更松，会被截断或拒收`);
    const picRules = ((model.pic as Record<string, unknown> | undefined)?.rules || []) as {
      type?: string;
      value?: number;
    }[];
    const picMin = picRules.find((r) => /array_min_length/.test(String(r.type)))?.value;
    const picMax = picRules.find((r) => /array_max_length/.test(String(r.type)))?.value;
    if (typeof picMin === 'number' && p.images.minMain < picMin)
      warnings.push(`服务端要求主图至少 ${picMin} 张，配置的 ${p.images.minMain} 更松`);
    if (typeof picMax === 'number' && p.images.maxMain > picMax)
      warnings.push(
        `服务端要求主图最多 ${picMax} 张，配置的 ${p.images.maxMain} 更松，多余会被丢掉`,
      );
    if (typeof picMin === 'number')
      notes.push(`服务端 pic 规则：${picMin}–${String(picMax ?? '?')} 张`);
  }

  return { errors, warnings, notes };
}
