import type { PlatformId } from './platforms';
import type { AccountKind } from './shop-account';

export type { PlatformId };

export type Asset = {
  id: string;
  name: string;
  url: string;
  bytes: number;
  width: number;
  height: number;
  format?: 'png' | 'jpg';
};
export type ImageTarget = { kind: 'main' | 'detail' | 'sku'; index?: number };
/** 到店安装服务：开启后每个 SKU 还必须填写轮辋直径（见 pdd-rim.ts）。 */
export type InstallService = {
  /** 到店安装类型：配送到店 / 配送到家。 */
  delivery: 'store' | 'home';
  /** 后台服务模板 ID，形如 SIST_418714932725772662。 */
  template: string;
};
export type Sku = {
  spec: string;
  group: string;
  single: string;
  stock: string;
  code?: string;
  image?: string;
  options?: { name: string; value: string }[];
  /** 轮辋直径，取后台下拉的文案（如「17英寸」「防爆胎18英寸」），见 pdd-rim.ts。 */
  rim?: string;
};
export type ProductAttribute = { name: string; value: string; required: boolean };
export type Services = {
  sevenDay: string;
  invoice: string;
  authenticity: string;
  /**
   * 抖店的到店安装：后台要的是「模板名 或 模板数字 ID」二选一
   * （拼多多那套走 install + sku.rim，两者互不影响）。
   */
  storeInstallation?: { templateId?: string; templateName?: string };
};
/**
 * 淘宝/天猫发品专有设置。拼多多模板没有这些项，因此整体可选：
 * 只有 `taobao` 存在时，才是淘宝模板导入的商品。
 */
export type TaobaoListing = {
  /** 发货地，天猫必填且必须级联到市。 */
  originProvince: string;
  originCity: string;
  /** 提取方式：邮寄 / 电子交易凭证。 */
  extractWay: string;
  /** 运费承担：卖家承担 / 买家承担。 */
  freightBearer: string;
  /** 发货时间：今日发 / 48小时 / 大于48小时。 */
  deliveryTime: string;
  /** 上架时间：放入仓库 / 立刻上架 / 定时上架。 */
  shelfTime: string;
  /** 返点比例，0.5–1.5，须为 0.5 的整数倍。 */
  auctionPoint: string;
};
/** 隔离测试的状态：pass / fail 之外的「跳过」表示需要登录态才能做。 */
export type SandboxStatus = 'pass' | 'fail' | 'skip';

export type SandboxCheck = {
  /** 用例编号，跟测试计划对齐（T- 离线自检，E- 真店，D- 安全）。 */
  id: string;
  title: string;
  /** S = 安全与正确性，A = 功能，B = 体验。 */
  level: 'S' | 'A' | 'B';
  status: SandboxStatus;
  detail: string;
  evidence?: string;
};

export type SandboxReport = {
  startedAt: string;
  finishedAt: string;
  verdict: SandboxStatus;
  checks: SandboxCheck[];
};

export type Product = {
  /** 采集来源：这条资料是从哪家店的哪个商品采来的（0.1.67 起用于去重与回填）。 */
  collectionSource?: { shopId: string; goodsId: string };
  id: string;
  code: string;
  title: string;
  category: string;
  brand: string;
  material: string;
  audience: string;
  foldable: string;
  reference: string;
  skuCode: string;
  discount: string;
  shipping: string;
  freight: string;
  expectedShop: string;
  /** 绑定的店铺记录 ID：执行时优先用它（店铺改名不受影响），留空才按 expectedShop 名称解析。 */
  shopId?: string;
  /** 拼多多叶子类目 ID，按店铺资质核验；category 文本仅供显示。 */
  pddCategoryId?: number;
  /** 该类目 ID 对应的店铺，店铺改变时必须重选类目。 */
  pddCategoryShopId?: string;
  demo: boolean;
  source: string;
  skus: Sku[];
  /** 商家编码。天猫是独立于货号的选填字段；未填时沿用商品编码。 */
  outerId?: string;
  main: string[];
  detail: string[];
  /** 淘宝专有的选填图片位；拼多多商品为空数组。 */
  threeToFour?: string[];
  whiteBg?: string[];
  usp?: string[];
  /** 淘宝发品设置；拼多多商品为 undefined。 */
  taobao?: TaobaoListing;
  images: Record<string, Asset>;
  savedAt?: string;
  templateFormat: string;
  attributes?: ProductAttribute[];
  services?: Services;
  /** 到店安装服务；未开启时为 undefined。 */
  install?: InstallService;
  demoDeclared?: boolean;
  /** 抖店专属：导购短标题（≤30 字）。 */
  shortTitle?: string;
  /** 抖店专属：价格库存、上下架等标量节点覆盖。 */
  sale?: Record<string, unknown>;
  /** 抖店专属：表单节点覆盖，执行时仍按平台白名单校验。 */
  fields?: Record<string, unknown>;
  /** 商品视频 ID（视频空间里的 videoId，先人工上传一次再复用）。 */
  videoId?: string;
};
export type ShopLoginMode = 'password' | 'sms';
export type ShopLoginObservation = {
  status:
    | 'awaiting_verification'
    | 'verified'
    | 'logged_in_unverified'
    | 'not_logged_in'
    | 'shop_mismatch';
  checkedAt: string;
};
export type ShopBrowserProfile = {
  provider: 'bitbrowser';
  /** 比特浏览器窗口唯一 ID（32 位字符串）。 */
  profileId: string;
  /** 比特浏览器窗口序号（用于界面展示，如 #3）。 */
  profileSeq?: number;
  /** 比特浏览器窗口名称快照（用于界面展示）。 */
  profileName?: string;
  /** 可选自定义本机 API 地址，默认 http://127.0.0.1:54345。 */
  apiUrl?: string;
};
export type BitBrowserProfileInfo = {
  id: string;
  seq: number;
  name: string;
  coreProduct: string;
  coreVersion: string;
  cdpSupported: boolean;
  status: number;
  remark: string;
  /** 窗口当前是否运行中（来自本机只读查询）。 */
  running?: boolean;
  /** 窗口当前本机调试端口（运行中时返回）。 */
  debugPort?: string;
};
export type BitBrowserListResult = {
  available: boolean;
  message: string;
  apiUrl: string;
  latencyMs?: number;
  checkedAt?: string;
  profiles: BitBrowserProfileInfo[];
};
export type ShopListingPriceMode = 'none' | 'percent' | 'fixed';
export type ShopListingPriceEnding = 'none' | 'int' | '.9' | '.8' | '.99';
export type ShopMainImageOrder = 'keep' | 'rotate' | 'shuffle_rest' | 'shuffle_all';
export type ShopListingRule = {
  /** 价格调整方式：不变 / 按比例(%) / 固定加减(元)。 */
  priceMode?: ShopListingPriceMode;
  /** 调价值：percent 时为百分比（如 10 表示 +10%）；fixed 时为元（如 15 或 -5）。 */
  priceValue?: number;
  /** 尾数规则：不变 / 整元 / .9 / .8 / .99。 */
  priceEnding?: ShopListingPriceEnding;
  /** 主图防同质化重排策略。 */
  mainImageOrder?: ShopMainImageOrder;
  /** SKU 商家编码前缀（如 D2-），自动拼到编码前防重复。 */
  skuCodePrefix?: string;
  /** 商品标题前缀（自动按平台 60 字符权重安全截断）。 */
  titlePrefix?: string;
  /** 商品标题后缀。 */
  titleSuffix?: string;
};
export type Shop = {
  id: string;
  name: string;
  account: string;
  credentialsSaved: boolean;
  /** 抖店可选短信验证码人工登录；默认值兼容旧账号密码店铺。 */
  loginMode?: ShopLoginMode;
  updatedAt: string;
  /** 旧资料没有该字段，读取时按拼多多处理，见 platforms.ts。 */
  platform?: PlatformId;
  /**
   * 首次登录核对成功后写入的后台身份编号（拼多多 `mall_id` / 用户 `id`）。
   * 账号在后台的显示形态千变万化，这两个整数不变；有绑定就只比整数，
   * 不再靠页面文字解析。账号被改动时绑定作废，见 shop-service.ts。
   */
  mallId?: number;
  userId?: number;
  /** 录入口径：main:sub、mobile、email、numeric-id、plain。 */
  accountKind?: AccountKind;
  /** 最近一次写入绑定的时间。 */
  boundAt?: string;
  /** 持久化的登录观察记录；仅是历史状态，不代表当前浏览器仍登录或身份已绑定。 */
  loginObservation?: ShopLoginObservation;
  /** 最近一次核验时页面里的登录账号 uid（账号级指纹，用于发现换号，不能当店铺编号）。 */
  loginUid?: string;
  /**
   * 这家店惯用的到店安装模板。资料里没填模板时用它，
   * 运营只在界面上选一次，之后新建商品自动带上。
   */
  installTemplate?: { id: string; label: string };
  /**
   * 抖店稳定店铺编号（getSchema.context.shop_id）。首次核对时读取，
   * 运营确认后绑定；换账号或换平台必须作废，不能沿用旧店。
   */
  douyinShopId?: string;
  /** 抖店店铺编号的绑定时间。 */
  douyinBoundAt?: string;
  /** 可选隔离浏览器环境绑定（如比特浏览器 CDP 免扩展直连）。 */
  browserProfile?: ShopBrowserProfile;
  /** 可选多店差异化调价与防同质化铺货规则（仅作用于草稿快照，不改原商品库）。 */
  listingRule?: ShopListingRule;
};
export type ShopGoods = {
  /** 这一条要走「导出成 Excel 文件」还是「存进商品库」。 */
  operation?: 'file' | 'library';
  goodsId: string;
  title: string;
  thumbnail: string;
  price: string;
  editUrl?: string;
  status?: 'waiting' | 'reading' | 'done' | 'failed' | 'stopped';
  message?: string;
};
export type CollectionState = {
  operation?: 'file' | 'library';
  shopId: string;
  shopName: string;
  status: 'idle' | 'listing' | 'ready' | 'exporting' | 'done' | 'error' | 'cancelled';
  message: string;
  goods: ShopGoods[];
  completeList: boolean;
  completed: number;
  total: number;
  outputPath?: string;
  exportIds?: string[];
};
export type ShopLoginStatus =
  | 'running'
  | 'succeeded'
  | 'verification_required'
  | 'credentials_rejected'
  | 'not_logged_in'
  | 'shop_mismatch'
  | 'identity_unknown'
  | 'logged_in_unverified'
  | 'failed';
export type ShopLoginEvent = {
  name: string;
  startedAt: string;
  status: 'running' | 'done' | 'failed';
  durationMs?: number;
};
export type ShopLoginResult = {
  shopId: string;
  /** Login flow mode: password/email or SMS. */
  loginMode?: ShopLoginMode;
  attemptId?: string;
  status: ShopLoginStatus;
  message: string;
  startedAt: string;
  durationMs?: number;
  events: ShopLoginEvent[];
  errorCode?: TaskErrorCode;
};
export type TaskStatus =
  'prepared' | 'running' | 'awaiting_user' | 'succeeded' | 'failed' | 'uncertain';
export type TaskStep =
  | 'connect'
  | 'login'
  | 'resources'
  | 'form'
  | 'basic'
  | 'skus'
  | 'services'
  | 'images'
  | 'pre_save'
  | 'save'
  | 'saved_fields'
  | 'draft_list';
export type RecoveryAction =
  | 'retry'
  | 'inspect_form'
  | 'readback'
  | 'edit_product'
  | 'confirm_shop'
  | 'restart_form'
  /** 抖店：类目 / 属性 / 规格模板要重新拉一次 */
  | 'resources'
  /** 抖店：等分步向导的表单渲染出来 */
  | 'wait_form_ready'
  /** 抖店：关掉挡路的提示弹层 */
  | 'dismiss_notice'
  /** 抖店：等主图上传完成 */
  | 'wait_uploads';
export type TaskErrorCode =
  | 'invalid_product'
  | 'shop_changed'
  | 'login_required'
  | 'browser_unavailable'
  | 'page_timeout'
  | 'form_changed'
  | 'form_lost'
  | 'upload_uncertain'
  | 'unsupported_category_spec'
  | 'save_uncertain'
  | 'saved_mismatch'
  | 'paused'
  | 'platform_changed';
export type BackendCheck = {
  key?: string;
  label: string;
  status: 'pending' | 'passed' | 'failed' | 'not_checked' | 'not_applicable';
  message?: string;
  checkedAt?: string;
  stage?: 'form' | 'pre_save' | 'saved';
};
export type StepTiming = {
  name: string;
  step?: TaskStep;
  attempt: number;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  status: 'running' | 'done' | 'failed' | 'interrupted';
};
export type Task = {
  id: string;
  shopId: string;
  shopName: string;
  /** 建任务时店铺所属平台；旧任务没有该字段，按店铺当前平台处理。 */
  platform?: PlatformId;
  code: string;
  title: string;
  status: TaskStatus;
  time: string;
  productSnapshot: Product;
  /** 新建拼多多/抖店任务分别走 API；旧任务缺省时保留原执行方式。 */
  executionMode?: 'pdd_api' | 'douyin_api';
  apiDraft?: {
    createAttemptedAt?: string;
    commitId?: string;
    categoryId?: number;
    freightId?: number;
    services?: { refund: number; invoice: number; authenticity: number };
    uploads?: Record<string, { url: string; width: number; height: number }>;
    /** 到店安装模板在页面下拉里解析出来的模板 ID（资料里填名字时用）。 */
    installTemplateId?: string;
    /** 规格维度别名映射（如 颜色 → 颜色分类），供保存后读回核对一致。 */
    specAliases?: Record<string, string>;
    /** 抖店：保存成功后回写的商品编号，重跑时用它更新同一条而不是再建一条。 */
    productId?: string;
  };
  backendChecks?: BackendCheck[];
  phase?: string;
  message?: string;
  formUrl?: string;
  goodsId?: string;
  saveAttemptedAt?: string;
  result?: { goodsId: string; status: string; shopName: string; title: string; verifiedAt: string };
  logs?: { time: string; message: string }[];
  evidence?: string;
  startedAt?: string;
  completedAt?: string;
  attempt?: number;
  timings?: StepTiming[];
  runElapsedMs?: number;
  revision?: number;
  clearedAt?: string | null;
  shopSnapshot?: {
    name: string;
    account: string;
    updatedAt: string;
    platform?: PlatformId;
    douyinShopId?: string;
  };
  checkpoint?: { step: TaskStep; state: 'running' | 'done'; updatedAt: string };
  error?: {
    code: TaskErrorCode;
    message: string;
    recovery: RecoveryAction;
    details?: Record<string, unknown>;
  };
  /** One-use Agent recovery intent: verify an existing login, never submit credentials. */
  loginCheckOnly?: true;
  skuImageManifest?: {
    goodsId: string;
    slots: Record<string, { assetId: string; remoteUrl: string }>;
  };
  uploadManifest?: { goodsId: string; main: string[]; detail: string[] };
  uploadSubmission?: { goodsId: string; main?: string[]; detail?: string[] };
  previousGoodsIds?: string[];
  /** 本次多店上新时应用的差异化铺货规则快照（用于后续更新任务资料时复用）。 */
  listingRule?: ShopListingRule;
  agentDiagnosis?: AgentDiagnosis;
  automaticDiagnosisAttempt?: number;
  autoRecoveryCount?: number;
};
export type TaskUpdate = Omit<Task, 'productSnapshot'>;
export type AgentConfig = {
  baseUrl: string;
  model: string;
  keySaved: boolean;
  updatedAt?: string;
  autoAdaptNewCategory?: boolean;
  autoActivateVerified?: boolean;
  autoDiagnose?: boolean;
  autoReadPage?: boolean;
  autoRecover?: boolean;
};
export type AgentConfigInput = {
  baseUrl: string;
  model: string;
  apiKey: string;
  clearKey?: boolean;
  autoAdaptNewCategory?: boolean;
  autoActivateVerified?: boolean;
  autoDiagnose?: boolean;
  autoReadPage?: boolean;
  autoRecover?: boolean;
};
export type CategoryRecipeStatus = 'candidate' | 'verified' | 'active';
export type CategoryRecipeSummary = {
  platform: PlatformId;
  categoryKey: string;
  categoryPath: string;
  status: CategoryRecipeStatus;
  verified: boolean;
  updatedAt: string;
  verifiedAt?: string;
  activatedAt?: string;
  model?: string;
  fieldAliasCount: number;
  optionAliasCount: number;
  extractorCount: number;
  safeDefaultCount: number;
  manualRequired: string[];
};
export type CategoryRecipeDetail = {
  platform: PlatformId;
  categoryKey: string;
  categoryPath: string;
  status: CategoryRecipeStatus;
  fieldAliases: Record<string, string>;
  optionAliases: Record<string, Record<string, string>>;
  extractors: Array<{
    targetProp: string;
    source: 'title' | 'spec' | 'title+spec';
    regex: string;
    group?: number;
    template?: string;
  }>;
  safeDefaults: Record<string, string>;
  manualRequired: string[];
};
export type AgentAction = 'edit_product' | 'resume' | 'readback' | 'manual';
export type AgentProposal = { action: AgentAction; reason: string; evidence: string[] };
export type AgentDiagnosis = {
  id: string;
  status: 'running' | 'done' | 'failed' | 'interrupted';
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  model: string;
  endpoint: string;
  fingerprint: string;
  summary?: string;
  proposals?: AgentProposal[];
  error?: string;
  sources: string[];
  tokens?: number;
  pageRequested: boolean;
  trigger?: 'manual' | 'automatic';
  automaticAction?: 'resume' | 'readback';
  operations?: { name: string; ok: boolean; message: string; durationMs: number }[];
};
export type Workspace = {
  products: Product[];
  shops: Shop[];
  tasks: Task[];
  version: string;
  encryptionAvailable: boolean;
};
export type ShopInput = {
  id?: string;
  /** 抖店店铺编号：同一手机号下用它区分不同店铺（通常由「核对登录」写回，也可保存时直接给）。 */
  douyinShopId?: string;
  name: string;
  account: string;
  password: string;
  platform?: PlatformId;
  loginMode?: ShopLoginMode;
  /** 传 null 表示清除隔离浏览器绑定，切回系统浏览器扩展模式。 */
  browserProfile?: ShopBrowserProfile | null;
  /** 传 null 表示清除店铺差异化铺货规则。 */
  listingRule?: ShopListingRule | null;
};
export type BrowserConnectionStatus = {
  state:
    'ready' | 'extension_disconnected' | 'service_unavailable' | 'version_mismatch' | 'unsupported';
  message: string;
  httpAddress: string;
  wsAddress: string;
  serviceVersion?: string;
  extensionVersion?: string;
  suggestedCommand?: string;
};
export type UpdateFile = {
  platform: string;
  arch: string;
  url: string;
  size: number;
  sha256: string;
};
export type UpdateRelease = {
  version: string;
  notes: string;
  file: UpdateFile;
  signatureVerified?: boolean;
};
export type UpdateState = {
  status: 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'error';
  currentVersion: string;
  feedUrl: string;
  received: number;
  release?: UpdateRelease;
  message?: string;
  currentNotes?: string;
};
/**
 * 从当前已打开的抖店页面只读提取的品牌候选。
 * 该契约不给渲染层任何浏览器动作能力。
 */
export type DouyinBrandCandidate = { label: string; id: string | null };
export type DouyinCategoryMappingPreview = {
  status: 'invalid' | 'unmapped' | 'mapped';
  sources: Array<'global' | 'shop'>;
  errors: string[];
  warnings: string[];
  mapping?: {
    sourcePath: string;
    targetPath: string[];
    expectedLeafId: string | null;
    plugin: 'generic' | 'tire';
  };
};
export type DouyinBrandProbeResult =
  | { status: 'not_3c_page'; leafId: string | null }
  | { status: 'unavailable'; reason: string }
  | { status: 'empty' }
  | { status: 'candidates_without_id'; candidates: DouyinBrandCandidate[] }
  | { status: 'unique'; candidate: { label: string; id: string } }
  | { status: 'multiple'; candidates: Array<{ label: string; id: string }> };

export type ProbedModelInfo = {
  id: string;
  label?: string;
  imageGen: boolean;
  referenceEdit: boolean;
  vision: boolean;
  recommended?: boolean;
};

export type ModelProbeResult = {
  ok: true;
  source: 'remote' | 'fallback';
  models: ProbedModelInfo[];
  durationMs: number;
  message: string;
};

export type CategoryPropertySpec = {
  name: string;
  required: boolean;
  controlType: 'text' | 'single' | 'multi';
  options: string[];
  unit?: string;
  maxChoose?: number;
};

export type CategoryAdaptationProfile = {
  id: string;
  platform: PlatformId;
  shopId: string;
  shopName: string;
  categoryPath: string;
  catId?: number;
  freightTemplates: string[];
  shippingDefault: string;
  properties: CategoryPropertySpec[];
  defaultValues: Record<string, string>;
  verifiedAt: string;
  source: 'agent' | 'probe' | 'manual';
};

export type DiagnosticBundle = {
  schemaVersion: 1;
  appVersion: string;
  createdAt: string;
  platform: PlatformId;
  errorCode: string;
  errorStage?: string;
  sanitizedMessage: string;
  categoryPath: string;
  catId?: number;
  propertySpecs: CategoryPropertySpec[];
  skuDimensionCount: number;
  userNote?: string;
};

export type DiagnosticUploadResult = {
  ok: true;
  receiptId?: string;
  message: string;
};

export type DiagnosticUploadConfig = {
  endpointUrl: string;
  updatedAt?: string;
};

export type CopilotChatMessage = {
  role: 'user' | 'assistant';
  content: string;
};

export type CopilotToolLog = {
  name: string;
  label: string;
  ok: boolean;
  summary: string;
};

export type CopilotAttachedAsset = {
  id: string;
  name: string;
  role: 'main' | 'detail';
};

export type CopilotActionCard =
  | {
      kind: 'export_category_excel';
      label: string;
      profileId: string;
      categoryPath: string;
    }
  | {
      kind: 'open_diagnostic';
      label: string;
      taskId?: string;
      platform?: PlatformId;
      categoryPath?: string;
    }
  | {
      kind: 'retry_task';
      label: string;
      taskId: string;
      productCode: string;
      shopName: string;
    }
  | {
      kind: 'create_and_start_draft';
      label: string;
      productId: string;
      productCode: string;
      shopId: string;
      shopName: string;
    }
  | {
      kind: 'open_agent_settings';
      label: string;
    };

export type CopilotMediaPreview = {
  title: string;
  usedVision: boolean;
  main: { url: string; name: string }[];
  detail: { url: string; name: string }[];
  skuColors: { color: string; url: string }[];
};

export type CopilotChatResponse = {
  reply: string;
  toolLogs: CopilotToolLog[];
  actions: CopilotActionCard[];
  mediaPreview?: CopilotMediaPreview;
  usedModel?: string;
};

export interface DesktopApi {
  collectionState(): Promise<CollectionState>;
  collectShop(shopId: string): Promise<CollectionState>;
  exportShopGoods(goodsIds: string[]): Promise<CollectionState | null>;
  /** 把在售商品直接存进商品库（0.1.67 起与「导出 Excel」并列的一条路）。 */
  saveShopGoodsToLibrary(shopId: string, goodsIds: string[]): Promise<CollectionState>;
  cancelCollection(): Promise<void>;
  showCollectionFile(): Promise<void>;
  onCollectionChanged(listener: (state: CollectionState) => void): () => void;
  exportProduct(product: Product): Promise<string | null>;
  /** 把商品库里选中的资料一次导出成一个 Excel。 */
  exportSavedProducts(ids: string[]): Promise<string | null>;
  updateState(): Promise<UpdateState>;
  checkUpdate(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  cancelUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  openUpdateInstaller(): Promise<void>;
  onUpdateChanged(listener: (state: UpdateState) => void): () => void;
  browserConnection(): Promise<BrowserConnectionStatus>;
  /** 查询本机比特浏览器在线状态与窗口列表（脱敏，不含代理密码）。 */
  bitbrowserList(apiUrl?: string): Promise<BitBrowserListResult>;
  /** 获取本机保存的比特浏览器 Local API 地址。 */
  bitbrowserGetConfig(): Promise<{ apiUrl: string }>;
  /** 保存比特浏览器 Local API 地址并返回最新检测结果。 */
  bitbrowserSaveConfig(apiUrl: string): Promise<BitBrowserListResult>;
  /** 手动打开指定的比特浏览器窗口。 */
  bitbrowserOpen(
    profileId: string,
    apiUrl?: string,
  ): Promise<{ profileId: string; http: string; ws: string }>;
  /** 单独绑定、换绑或解绑店铺的比特浏览器窗口。 */
  bindShopBrowser(input: {
    shopId: string;
    browserProfile: ShopBrowserProfile | null;
  }): Promise<Workspace>;
  /** 查询多店并发上新上限与当前活跃店铺。 */
  concurrencyGet(): Promise<{ maxConcurrentShops: number; activeShopIds: string[] }>;
  /** 设置多店并发上新上限（1~10 家，仅对独立比特窗口生效）。 */
  concurrencySet(
    maxConcurrentShops: number,
  ): Promise<{ maxConcurrentShops: number; activeShopIds: string[] }>;
  /** 重启本机守护进程并重新检测（更新 App 后「连接失效」用这个一键修）。 */
  repairBrowserConnection(): Promise<BrowserConnectionStatus>;
  exportBrowserExtension(): Promise<{ folder: string; zip: string }>;
  copyBrowserExtensionPath(): Promise<{ folder: string; zip: string }>;
  openBrowserGuide(): Promise<void>;
  openBrowserHelp(): Promise<void>;
  copyBridgeAddress(): Promise<void>;
  copyExtensionPage(browser: 'chrome' | 'edge'): Promise<void>;
  load(): Promise<Workspace>;
  importData(
    kind: 'excel' | 'folder' | 'example',
  ): Promise<{ products: Product[]; failures: { file: string; reason: string }[] } | null>;
  importDroppedFiles(
    files: File[],
  ): Promise<{ products: Product[]; failures: { file: string; reason: string }[] } | null>;
  supplement(): Promise<Asset[] | null>;
  saveProducts(products: Product[]): Promise<Workspace>;
  removeProducts(ids: string[]): Promise<Workspace>;
  saveShop(input: ShopInput): Promise<Workspace>;
  /** 删除店铺记录：商品资料与执行记录不动。 */
  removeShop(id: string): Promise<Workspace>;
  /** 读后台「配送到店模板」下拉里的模板，给界面做下拉用。 */
  installTemplates(productId: string): Promise<{ label: string; value: string }[]>;
  /** 严格只读当前已打开的抖店页面品牌候选；不会建立或改变浏览器会话。 */
  probeDouyinVisibleBrand(shopId: string): Promise<DouyinBrandProbeResult>;
  /** 本机运行环境自检：系统版本、缩放、磁盘、浏览器、连接服务。 */
  checkEnvironment(): Promise<EnvCheckReport>;
  /** 在临时目录里跑隔离测试：零网络、不碰真实资料库。 */
  runSandboxTests(): Promise<SandboxReport>;
  /** 真店只读校验：只 GET 后台接口，不写任何数据（需要登录态）。 */
  runLiveReadCheck(shopId: string): Promise<SandboxCheck[]>;
  /** 串店防护反向验证：用假编号确认「不一致会被拦住」，不写任何数据。 */
  runIdentityGuardCheck(shopId: string): Promise<SandboxCheck[]>;
  /** 真店建草稿 → 读回 → 删除；会写后台，调用前必须让用户确认。 */
  runDraftLifecycleCheck(shopId: string): Promise<SandboxCheck[]>;
  sandboxReportText(report: SandboxReport): Promise<string>;
  /** 打开项目仓库（关于页用；桌面端不允许直接跳外链）。 */
  openRepository(): Promise<unknown>;
  /** 首次安装或版本变化后主进程自动自检，不合格时推一次；返回取消监听。 */
  onEnvNotice(listener: (report: EnvCheckReport) => void): () => void;
  /** 按后台 schema 导出某个叶子类目的属性清单（只读，不发布不保存）。 */
  douyinAttributeSheet(input: {
    shopId: string;
    categoryId: string;
    categoryPath?: string;
  }): Promise<{ path: string; count: number; required: number }>;
  /** 只读预览当前店会采用的来源类目映射；不访问平台或浏览器。 */
  previewDouyinCategoryMapping(input: {
    shopId: string;
    sourcePath: string;
  }): Promise<DouyinCategoryMappingPreview>;
  /** 类目树：roots 一级、children 子级、detail 反查全路径（全部来自商家后台）。 */
  categories(input: {
    kind: 'roots' | 'children' | 'detail';
    id?: number;
    /** 店铺 ID：类目树按店铺资质返回，不同店铺不一样。 */
    shopId: string;
  }): Promise<
    | { id: number; name: string; leaf: boolean }[]
    | { id: number; path: string; names: string[]; leaf: boolean }
    | undefined
  >;
  /** 把这件商品的模板记到店铺上，下次新建商品自动带。 */
  bindInstallTemplate(
    productId: string,
    template: { id: string; label: string },
  ): Promise<Workspace>;
  loginShop(input: {
    id: string;
    mode: 'relogin' | 'check';
    attemptId?: string;
  }): Promise<ShopLoginResult>;
  onShopLoginChanged(listener: (result: ShopLoginResult) => void): () => void;
  prepareTasks(input: {
    shopId: string;
    productIds: string[];
    listingRule?: ShopListingRule | null;
  }): Promise<{ workspace: Workspace; taskIds: string[] }>;
  runTasks(ids: string[]): Promise<Workspace>;
  resumeTask(id: string): Promise<Workspace>;
  restartTask(id: string): Promise<Workspace>;
  confirmTaskShop(id: string): Promise<Workspace>;
  updateTaskProduct(id: string): Promise<Workspace>;
  onTaskChanged(listener: (task: TaskUpdate) => void): () => void;
  stopTasks(shopId?: string): Promise<Workspace>;
  clearTaskRecords(ids: string[]): Promise<Workspace>;
  restoreTaskRecords(ids: string[]): Promise<Workspace>;
  openEvidence(id: string): Promise<void>;
  /** 模板按平台区分：拼多多与天猫的发品表单字段不同，不能共用一份。 */
  downloadTemplate(kind?: 'blank' | 'example', platform?: PlatformId): Promise<boolean>;
  showDataFolder(): Promise<void>;
  agentConfig(): Promise<AgentConfig>;
  saveAgentConfig(input: AgentConfigInput): Promise<AgentConfig>;
  testAgentConfig(input: AgentConfigInput): Promise<{ model: string; durationMs: number }>;
  probeAgentModels(input: AgentConfigInput): Promise<ModelProbeResult>;
  categoryRecipesList(): Promise<CategoryRecipeSummary[]>;
  categoryRecipeDetail(input: {
    platform: PlatformId;
    categoryKey: string;
  }): Promise<CategoryRecipeDetail | null>;
  categoryRecipeSetStatus(input: {
    platform: PlatformId;
    categoryKey: string;
    status: 'verified' | 'active';
  }): Promise<CategoryRecipeSummary[]>;
  categoryRecipeDelete(input: {
    platform: PlatformId;
    categoryKey: string;
  }): Promise<CategoryRecipeSummary[]>;
  categoryRecipeExport(input: {
    platform: PlatformId;
    categoryKey: string;
  }): Promise<{ path: string } | null>;
  categoryRecipeImport(): Promise<{
    imported: CategoryRecipeSummary;
    list: CategoryRecipeSummary[];
  } | null>;
  diagnoseTask(input: { id: string; includePage: boolean }): Promise<Workspace>;
  confirmAgentAction(input: {
    id: string;
    diagnosisId: string;
    proposalIndex: number;
  }): Promise<Workspace>;
  mcpStatus(): Promise<McpStatus>;
  mcpUpdate(input: Partial<McpConfig> & { rotateToken?: boolean }): Promise<McpStatus>;
  mcpCopyConfig(): Promise<string>;
  mcpCopyPrompt(): Promise<string>;
  aiImageConfigGet(): Promise<ImageProviderSettings>;
  aiImageConfigSave(input: ImageProviderPresetInput): Promise<ImageProviderSettings>;
  aiImageConfigDelete(id: string): Promise<ImageProviderSettings>;
  aiImageConfigSetActive(id: string): Promise<ImageProviderSettings>;
  aiImageConfigTest(
    input: ImageProviderPresetInput,
  ): Promise<{ ok: true; model: string; durationMs: number; message: string }>;
  aiImageConfigProbeModels(input: ImageProviderPresetInput): Promise<ModelProbeResult>;
  categoryListProfiles(filter?: {
    platform?: PlatformId;
    shopId?: string;
  }): Promise<CategoryAdaptationProfile[]>;
  categoryDeleteProfile(id: string): Promise<CategoryAdaptationProfile[]>;
  categoryProbeAndAdapt(input: {
    shopId: string;
    category: string;
    sampleTitle?: string;
    useAgent?: boolean;
  }): Promise<{
    profile: CategoryAdaptationProfile;
    mappedCount: number;
    unresolved: { name: string; reason: string }[];
  }>;
  categoryExportTemplate(profileId: string): Promise<{ canceled: boolean; filePath?: string }>;
  diagnosticConfigGet(): Promise<DiagnosticUploadConfig>;
  diagnosticConfigSave(input: { endpointUrl: string }): Promise<DiagnosticUploadConfig>;
  diagnosticBuild(input: {
    taskId?: string;
    platform?: PlatformId;
    categoryPath?: string;
    userNote?: string;
  }): Promise<DiagnosticBundle>;
  diagnosticExport(bundle: DiagnosticBundle): Promise<{ canceled: boolean; filePath?: string }>;
  diagnosticUpload(input: {
    bundle: DiagnosticBundle;
    endpointUrl?: string;
  }): Promise<DiagnosticUploadResult>;
  copilotChat(input: {
    messages: CopilotChatMessage[];
    attachedAssets?: CopilotAttachedAsset[];
  }): Promise<CopilotChatResponse>;
  copilotCreateAndStartTask(input: {
    productId: string;
    shopId: string;
  }): Promise<{ workspace: Workspace; taskIds: string[] }>;
  copilotPickFolder(): Promise<string | null>;
  copilotResolveDroppedPaths(
    files: File[] | FileList,
  ): Promise<{ folders: string[]; imageAssets: Asset[] }>;
  aiImagePickRefImages(): Promise<Asset[] | null>;
  aiImageImportRefPaths(files: File[]): Promise<Asset[]>;
  aiImagePickLocalResult(): Promise<Asset | null>;
  aiImageGenerateTitles(input: {
    platforms: PlatformId[];
    productDescription: string;
    currentTitle?: string;
  }): Promise<{
    titles: Partial<Record<PlatformId, { title: string; shortTitle?: string }>>;
    usedAi: boolean;
  }>;
  aiImagePlanSlots(input: AiImagePlanRequest): Promise<AiImagePlanResponse>;
  aiImageGenerateSlot(
    input: AiImageGenerateSlotRequest,
  ): Promise<{ asset: Asset; durationMs: number }>;
  aiImageDistillStyle(input: {
    assetId: string;
    slotKind?: 'auto' | 'hero' | 'carousel' | 'detail';
    hintName?: string;
  }): Promise<{
    slotKind: 'hero' | 'carousel' | 'detail';
    name: string;
    tag: string;
    desc: string;
    prompt: string;
    spec?: {
      visualAnchors: string[];
      lighting: string;
      backdrop: string;
      palette: string[];
      layoutZone: string;
      strippedEntities: string[];
    };
    asset: Asset;
  }>;
  aiImageDistillProductSuite(input: { productId: string }): Promise<{
    name: string;
    desc: string;
    visualTone: string;
    slots: {
      group: 'main' | 'detail';
      role: string;
      aspectRatio: '1:1' | '3:4';
      prompt: string;
    }[];
    coverUrl: string;
    sourceProductCode: string;
    sourceProductTitle: string;
    sampledCount: number;
  }>;
  aiImageCancel(): Promise<{ cancelled: number }>;
  aiImageCommitProduct(input: AiImageCommitRequest): Promise<AiImageCommitResult>;
  onWorkspaceChanged(listener: (workspace: Workspace) => void): () => void;
}
export type ImageProviderProtocol = 'openai' | 'gemini' | 'volcengine' | 'dashscope';
export type ImageProviderPreset = {
  id: string;
  name: string;
  protocol: ImageProviderProtocol;
  baseUrl: string;
  model: string;
  concurrency: number;
  keySaved: boolean;
  updatedAt: string;
};
export type ImageProviderPresetInput = {
  id?: string;
  name: string;
  protocol: ImageProviderProtocol;
  baseUrl: string;
  model: string;
  concurrency?: number;
  apiKey?: string;
  setActive?: boolean;
};
export type ImageProviderSettings = {
  activeId: string;
  presets: ImageProviderPreset[];
};
export type AiImageSlotGroup = 'main' | 'detail' | 'threeToFour' | 'whiteBg' | 'usp';
export type AiImageStyleId = 'ecommerce' | 'minimal' | 'premium' | 'warm' | 'whitebg';
export type AiImageResolvedTemplateId =
  'general' | 'home' | 'electronics' | 'beauty_health' | 'apparel' | 'food';
export type AiImageTemplateId = 'auto' | AiImageResolvedTemplateId;
export type AiImageSlotPlan = {
  id: string;
  group: AiImageSlotGroup;
  role: string;
  aspectRatio: '1:1' | '3:4';
  targetWidth: number;
  targetHeight: number;
  copyText: string;
  prompt: string;
  enabled: boolean;
};
export type AiImagePlanRequest = {
  platforms?: PlatformId[];
  platform?: PlatformId;
  productDescription?: string;
  title?: string;
  platformTitles?: Partial<Record<PlatformId, string>>;
  category?: string;
  audience?: string;
  sellingPoints?: string[];
  style?: AiImageStyleId;
  templateId?: AiImageTemplateId;
  renderText?: boolean;
  heroBadge?: string;
  promoTag?: string;
  mainCount?: number;
  detailCount?: number;
  taobaoExtras?: { threeToFour?: boolean; whiteBg?: boolean; usp?: boolean };
  useAiPlanner?: boolean;
};
export type AiImagePlatformPlan = {
  platform: PlatformId;
  title: string;
  shortTitle?: string;
  slots: AiImageSlotPlan[];
};
export type AiImagePlanResponse = {
  plans: AiImagePlatformPlan[];
  slots: AiImageSlotPlan[];
  resolvedTemplateId: AiImageResolvedTemplateId;
  usedAi: boolean;
};
export type AiImageGenerateSlotRequest = {
  providerId?: string;
  platform: PlatformId;
  slot: AiImageSlotPlan;
  referenceAssetIds: string[];
  /** 可选风格参考图（双图锁品复刻：只抄构图与光影，不抄原商品） */
  styleReferenceAssetId?: string;
  title?: string;
  style?: AiImageStyleId;
  templateId?: AiImageTemplateId;
  renderText?: boolean;
};
export type AiImageCommitRequest = {
  platform: PlatformId;
  existingProductId?: string;
  replaceExistingImages?: boolean;
  productInfo: {
    code?: string;
    title: string;
    shortTitle?: string;
    category?: string;
    brand?: string;
    spec?: string;
    groupPrice?: string;
    singlePrice?: string;
    stock?: string;
  };
  slots: { group: AiImageSlotGroup; assetId: string }[];
};
export type AiImageCommitResult = {
  workspace: Workspace;
  product: Product;
  issues: string[];
};
export type McpConfig = {
  enabled: boolean;
  port: number;
};

export type McpStatus = {
  enabled: boolean;
  running: boolean;
  port: number;
  url: string;
  token: string;
  toolCount: number;
  error?: string;
};

export type EnvCheckStatus = 'ok' | 'warn' | 'fail';

export type EnvCheckItem = {
  key: string;
  label: string;
  status: EnvCheckStatus;
  detail: string;
  hint?: string;
};

export type EnvCheckReport = {
  items: EnvCheckItem[];
  verdict: EnvCheckStatus;
  createdAt: string;
};

declare global {
  interface Window {
    desktop: DesktopApi;
  }
}
