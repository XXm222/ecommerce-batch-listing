/**
 * 平台元数据：界面文案、入口地址和该平台的能力边界。
 *
 * 这里只放平台级的公开信息（名称、入口、输入提示、支持范围），
 * 具体页面选择器只留在 `electron/platforms/` 下，不进入 React。
 */
export const PLATFORM_IDS = ['pdd', 'taobao', 'douyin'] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

export type PlatformDefinition = {
  id: PlatformId;
  /** 是否开放运营入口；关闭时保留资料与已有适配代码。 */
  enabled: boolean;
  /** 界面与执行记录中显示的平台名称 */
  label: string;
  /** 商家后台入口；连接浏览器时用它打开默认浏览器 */
  portal: string;
  /** 登录账号输入框的示例文案 */
  accountExample: string;
  /** 新增店铺时的账号格式说明 */
  accountHint: string;
  /** 是否支持「主账号:子账号」格式 */
  allowsSubAccount: boolean;
  /** 店铺名称是否可由登录账号（冒号前的部分）自动推导 */
  derivesNameFromAccount: boolean;
  /** 是否允许该平台的短信验证码人工登录模式。 */
  supportsSmsLogin?: boolean;
  /** 店铺名称输入框的提示 */
  namePlaceholder: string;
  /** 登录与核对弹窗中的说明 */
  loginHint: string;
  /** 该平台是否已实现商品草稿保存 */
  draftPublishing: boolean;
  /** 草稿流程未实现时对运营的说明 */
  draftPendingMessage: string;
};

export const PLATFORMS: Record<PlatformId, PlatformDefinition> = {
  pdd: {
    id: 'pdd',
    enabled: true,
    label: '拼多多',
    portal: 'https://mms.pinduoduo.com/home/',
    accountExample: '例如：手机号或主账号:子账号',
    accountHint: '用手机号登录就直接填手机号；子账号按后台的「主账号:子账号」填写。',
    allowsSubAccount: true,
    derivesNameFromAccount: false,
    namePlaceholder: '填写商家后台右上角头像下方的店铺名称',
    loginHint:
      '退出当前账号后，用此店铺保存的账号密码登录。若找不到退出入口，会清理此浏览器的拼多多商家后台 Cookie，同一浏览器的其他商家后台标签页也可能退出。',
    draftPublishing: true,
    draftPendingMessage: '',
  },
  taobao: {
    id: 'taobao',
    enabled: true,
    label: '淘宝',
    portal: 'https://myseller.taobao.com/home.htm',
    accountExample: '例如：淘宝会员名或手机号',
    accountHint:
      '填写千牛登录用的淘宝会员名或手机号；淘宝账号不是「店铺名:子账号」格式，店铺名称请手动填写。',
    allowsSubAccount: false,
    derivesNameFromAccount: false,
    namePlaceholder: '填写与千牛后台一致的店铺名称',
    loginHint:
      '在已连接浏览器打开千牛登录页，可用扫码、密码或短信登录；验证码和滑块由运营在浏览器中完成，脚本只负责填表和核对登录结果。',
    draftPublishing: true,
    draftPendingMessage: '',
  },
  douyin: {
    id: 'douyin',
    enabled: true,
    label: '抖店',
    portal: 'https://fxg.jinritemai.com/ffa/mshop/home',
    accountExample: '例如：13800000000 或 operator@example.com',
    accountHint:
      '账号格式：手机号（用手机号+短信验证码登录，程序只填手机号，验证码请人工收取输入）；或「会员名:子账号」（英文冒号，店铺名称自动取冒号前的文字）。也支持邮箱登录（邮箱+密码），邮箱账号请手动填写店铺名称。',
    derivesNameFromAccount: true,
    allowsSubAccount: true,
    supportsSmsLogin: true,
    namePlaceholder: '由登录账号中冒号前的店铺名自动生成，也可手动填写',
    loginHint:
      '在已连接浏览器打开抖店后台，使用「手机号+短信验证码」或邮箱登录；验证码、滑块和人脸由运营在浏览器中完成，登录后核对店铺名称。',
    // 抖店已接入草稿流程，但任务创建会强制要求店铺已绑定 getSchema.context.shop_id。
    // 未绑定、读到别的店铺编号或类目未验收时，主进程会拒绝执行。
    draftPublishing: true,
    draftPendingMessage: '',
  },
};

export const PLATFORM_ORDER: readonly PlatformId[] = PLATFORM_IDS;
export const DEFAULT_PLATFORM: PlatformId = 'pdd';

export function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === 'string' && (PLATFORM_IDS as readonly string[]).includes(value);
}

/** 旧资料没有平台字段，一律按拼多多读取，不做破坏性迁移。 */
export function normalizePlatform(value: unknown): PlatformId {
  return isPlatformId(value) ? value : DEFAULT_PLATFORM;
}

export function platformMeta(value: unknown): PlatformDefinition {
  return PLATFORMS[normalizePlatform(value)];
}

export function requireEnabledPlatform(value: unknown): PlatformDefinition {
  const meta = platformMeta(value);
  if (!meta.enabled) throw new Error(`${meta.label}暂未开放`);
  return meta;
}
