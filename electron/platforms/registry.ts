import { PddAdapter } from './pdd-adapter';
import { TaobaoAdapter } from './taobao-adapter';
import { DouyinAdapter } from './douyin-adapter';
import { requireEnabledPlatform, platformMeta, type PlatformId } from '../../src/platforms';
import type { PlatformAdapter } from '../execution';
import type { PageFacts, PageRecovery, RecoveryResult } from '../agent-service';
import type { CategoryAttributeAgent } from '../category-attribute-agent';
import type {
  CategoryPropertySpec,
  DouyinBrandProbeResult,
  Shop,
  ShopLoginEvent,
  Task,
} from '../../src/types';

/** 核对成功后带回的店铺后台身份；拼多多提供编号，淘宝暂不提供。 */
export type VerifiedIdentity = {
  mallId?: number;
  userId?: number;
  username?: string;
  nickname?: string;
  mallName?: string;
};

/**
 * 一个平台的运行时：执行器、登录核对、可选的页面诊断与恢复。
 * 平台之间互不共享选择器或页面脚本。
 */
export type PlatformRuntime = {
  id: PlatformId;
  portal: string;
  adapter: PlatformAdapter;
  verifyLogin(
    shop: Shop,
    mode: 'relogin' | 'check',
    onEvent: (event: ShopLoginEvent) => void,
  ): Promise<VerifiedIdentity | undefined>;
  inspectDiagnosis(task: Task, shop: Shop): Promise<PageFacts>;
  recoverPage(task: Task, shop: Shop, action: PageRecovery): Promise<RecoveryResult>;
  /** 读后台可选的到店安装模板；给了 editUrl 就先让桥接打开那个编辑页。 */
  installTemplates?(
    shop: Shop,
    editUrls?: string | string[],
  ): Promise<{ label: string; value: string }[]>;
  categories?(
    kind: 'roots' | 'children' | 'detail',
    id: number | undefined,
    shop: Shop,
  ): Promise<unknown>;
  /** 只读当前已绑定的抖店标签；不建连接、不导航、不改页面。 */
  probeVisibleBrand?(shop: Shop): Promise<DouyinBrandProbeResult>;
  /** 只读探测目标类目的后台属性 Schema 与运费模板（不写任何店铺数据）。 */
  probeCategorySchema?(
    shop: Shop,
    category: string,
  ): Promise<{
    categoryPath: string;
    catId: number;
    properties: CategoryPropertySpec[];
    freightTemplates: string[];
  }>;
};

export class PlatformRegistry {
  private readonly runtimes: Record<PlatformId, PlatformRuntime>;
  private readonly profileRuntimes = new Map<string, PlatformRuntime>();
  constructor(
    private readonly userDataDirectory: string,
    private readonly decrypt: (shop: Shop) => Promise<string>,
    private readonly categoryAgent?: CategoryAttributeAgent,
  ) {
    this.runtimes = {
      pdd: this.createRuntime('pdd'),
      taobao: this.createRuntime('taobao'),
      douyin: this.createRuntime('douyin'),
    };
  }
  private createRuntime(platform: PlatformId): PlatformRuntime {
    if (platform === 'taobao') {
      const taobao = new TaobaoAdapter(this.userDataDirectory, this.decrypt, this.categoryAgent);
      return {
        id: 'taobao',
        portal: platformMeta('taobao').portal,
        adapter: taobao,
        verifyLogin: async (shop, mode, onEvent) => {
          await taobao.verifyLogin(shop, mode, onEvent);
          return undefined;
        },
        inspectDiagnosis: (task, shop) => taobao.inspectDiagnosis(task, shop),
        recoverPage: (task, shop, action) => taobao.recoverPage(task, shop, action),
      };
    }
    if (platform === 'douyin') {
      const douyin = new DouyinAdapter(this.userDataDirectory, this.decrypt, this.categoryAgent);
      return {
        id: 'douyin',
        portal: platformMeta('douyin').portal,
        adapter: douyin,
        verifyLogin: async (shop, mode, onEvent) => {
          const identity = await douyin.verifyLogin(shop, mode, onEvent);
          return identity || undefined;
        },
        inspectDiagnosis: (task, shop) => douyin.inspectDiagnosis(task, shop),
        recoverPage: (task, shop, action) => douyin.recoverPage(task, shop, action),
        probeVisibleBrand: (shop) => douyin.probeVisibleBrand(shop),
        probeCategorySchema: (shop, category) => douyin.probeCategorySchema(shop, category),
      };
    }
    const pdd = new PddAdapter(this.userDataDirectory, this.decrypt, this.categoryAgent);
    return {
      id: 'pdd',
      portal: platformMeta('pdd').portal,
      adapter: pdd,
      verifyLogin: (shop, mode, onEvent) => pdd.verifyLogin(shop, mode, onEvent),
      inspectDiagnosis: (task, shop) => pdd.inspectDiagnosis(task, shop),
      recoverPage: (task, shop, action) => pdd.recoverPage(task, shop, action),
      installTemplates: (shop, editUrls) => pdd.installTemplates(shop, editUrls),
      probeCategorySchema: (shop, category) => pdd.probeCategorySchema(shop, category),
    };
  }
  of(platform: unknown): PlatformRuntime {
    return this.runtimes[requireEnabledPlatform(platform).id];
  }
  forShop(shop: Pick<Shop, 'platform' | 'browserProfile'> | undefined): PlatformRuntime {
    const platform = requireEnabledPlatform(shop?.platform).id;
    const profile = shop?.browserProfile;
    if (!profile?.provider || !profile.profileId) {
      return this.runtimes[platform];
    }
    // 每个比特/隔离浏览器窗口独立持有 Adapter 与 BrowserBridge，互不共享会话状态，支撑多店并发。
    const key = `${platform}:${profile.provider}:${profile.profileId}`;
    let runtime = this.profileRuntimes.get(key);
    if (!runtime) {
      runtime = this.createRuntime(platform);
      this.profileRuntimes.set(key, runtime);
    }
    return runtime;
  }
  /** 任务执行器按店铺当前平台与隔离环境取独立适配器。 */
  adapterFor(shop: Pick<Shop, 'platform' | 'browserProfile'>): PlatformAdapter {
    return this.forShop(shop).adapter;
  }
}
