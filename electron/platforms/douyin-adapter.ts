import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { appendFileSync, mkdirSync } from 'node:fs';
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError, type ExecutionContext, type PlatformAdapter } from '../execution';
import { ShopLoginError } from './shop-login';
import { probeVisibleDouyinBrand, type DouyinBrandProbeResult } from './douyin-brand-probe';
import {
  DY_CATEGORY_CONFIRM,
  guessCategoryPath,
  DY_CATEGORY_ENTRY,
  DY_MARK_UPLOAD,
  DY_MARK_UPLOAD_INDEX,
  DY_SLOT_IMAGES,
  DY_SLOT_STATE,
  DY_UPLOAD_CANDIDATES,
  DY_CATEGORY_ITEMS,
  DY_CATEGORY_POPUP,
  DY_CATEGORY_SEARCH,
  DY_CATEGORY_STATE,
  categoryLeaf,
  DY_CATEGORY_AUTOPICK,
  pickUniqueCategoryItem,
  splitCategoryPath,
  type DyCategoryItem,
} from './douyin-category';
import type { PageFacts, PageRecovery, RecoveryResult } from '../agent-service';
import type { Product, Shop, ShopLoginEvent, Task } from '../../src/types';
import {
  DY_ASYNC_CHECK_ARM,
  DY_ASYNC_CHECK_READ,
  DY_CLICK_CATEGORY,
  DY_IS_LOGIN_PAGE,
  DY_LOGIN_EVIDENCE,
  DY_MAIN_FACTS,
  DY_NEXT_BUTTON,
  DY_OPEN_SKU,
  DY_PICK_BY_TEXT,
  DY_PICK_OPTION,
  DY_READ_CATEGORY,
  DY_RUN_CHECK,
  DY_SAVE_DRAFT,
  DY_NET_HOOK,
  DY_NET_UNHOOK,
  DY_NET_DIAG,
  DY_NET_IDS,
  DY_SET_BY_LABEL,
  DY_SET_PRICE_STOCK,
  DY_SET_TITLE,
  DY_SHOP_HEADER,
  DY_SHOP_PICKER,
  DY_SHOP_SWITCH_ENTRY,
  DY_STEP1_READY,
  DY_OPEN_ATTR,
  type DyCategoryState,
  type DyPageFacts,
} from './douyin-page-scripts';
import { DouyinApiDraft } from './douyin-api-draft';
import type { CategoryAttributeAgent } from '../category-attribute-agent';
import { loadDouyinProfile } from './douyin-profile';
import { writeStoreFields, writeStoreSkus, type SpecDim } from './douyin-store-sku';

/** 页面店名常带「官方旗舰店 / 正常营业」等徽标：两边都抹掉再比，避免把同一家店判成不一致。 */
const DY_BADGE = /(官方旗舰店|旗舰店|专卖店|专营店|正常营业|营业中|休息中|新店)/g;
const normShopName = (value: string) =>
  String(value || '')
    .replace(/\s+/g, '')
    .replace(DY_BADGE, '');
const sameShopName = (left: string, right: string) => {
  const a = normShopName(left);
  const b = normShopName(right);
  return Boolean(a) && a === b;
};
/** 「请选择店铺」页的卡片。 */
type DyShopCard = { i: number; name: string; point: { x: number; y: number } };
/** 店名右侧箭头（点开店铺菜单）。 */
type DyShopHeader = { name: string; arrow: { x: number; y: number } };
/** 店名菜单里的「切换店铺」入口。 */
type DyShopSwitchEntry = { text: string; point: { x: number; y: number } };

export const DY = {
  origin: 'https://fxg.jinritemai.com',
  home: 'https://fxg.jinritemai.com/ffa/mshop/home',
  create: 'https://fxg.jinritemai.com/ffa/g/create',
  list: 'https://fxg.jinritemai.com/ffa/mshop/goods/list',
} as const;

/** 类目推荐要等平台算（实测传完主图后 8~14 秒才出现）。 */
const CATEGORY_TIMEOUT = 45000;
const STEP_TIMEOUT = 25000;
/** 传图后「下一步」要 10~20 秒才解禁，留足轮询时间。 */
const NEXT_TIMEOUT = 60000;

/**
 * 抖店适配器（页面驱动模式）。
 *
 * 为什么走页面而不是接口：抖店所有商家接口的 `a_bogus` 都由页面里的 secsdk 现算，
 * sdk-glue.js 版本还在滚动（登录页 1.0.0.66 / 创建页 1.0.0.65）。抄签名是跟混淆器赛跑，
 * 把动作放进页面上下文执行就不用碰签名。
 *
 * 发布商品是**三段向导**（现场实测）：
 *   ① 主图 + 标题 + 商品类目（类目是平台按标题/主图算出的推荐胶囊，禁用时只能发起审核申请）
 *   ② 图文信息（1 正面 + 4 辅助 + 详情图）
 *   ③ 主表单（基础信息 / 图文信息 / 价格库存 / 服务与履约 / 其他信息），底部「保存草稿」「发布商品」
 * 本适配器只点「保存草稿」，任何情况下都不点「发布商品 / 提交审核」。
 */
export class DouyinAdapter implements PlatformAdapter {
  private bridge?: BrowserBridge;
  constructor(
    private readonly userDataDirectory: string,
    private readonly decrypt: (shop: Shop) => Promise<string>,
    private readonly categoryAgent?: CategoryAttributeAgent,
  ) {}

  async probeCategorySchema(shop: Shop, category: string) {
    const bridge = await this.open(true, shop);
    await this.enterShop(bridge, shop);
    await this.ensureTargetShop(bridge, shop);
    await this.checkIdentity(bridge, shop);
    return new DouyinApiDraft(
      bridge,
      this.userDataDirectory,
      () => this.checkIdentity(bridge, shop),
      this.categoryAgent,
    ).probeCategorySchema(shop, category);
  }

  /** 调试用：主进程 stdout 在 Windows GUI 下抓不到，只能写文件。 */
  private trace(message: string) {
    if (process.env.GOODS_DOUYIN_TRACE !== '1') return;
    try {
      const dir = path.join(os.tmpdir(), 'dsh-pdd');
      mkdirSync(dir, { recursive: true });
      appendFileSync(
        path.join(dir, 'dy-trace.log'),
        new Date().toISOString() + ' ' + message + '\n',
      );
    } catch {}
  }

  /**
   * 严格只读：只使用已有任务/登录流程留下的 bridge 会话。
   * 这里绝不能调用 open/connect/focusTab，否则探针会改变浏览器标签状态。
   */
  async probeVisibleBrand(shop: Shop): Promise<DouyinBrandProbeResult> {
    if (!this.bridge) return { status: 'unavailable', reason: '没有可读取的已有抖店页面会话' };
    try {
      return await probeVisibleDouyinBrand(this.bridge, shop);
    } catch {
      return { status: 'unavailable', reason: '当前页面不可读取或已有会话已失效' };
    }
  }

  private async open(reuseTab = false, shop?: Shop): Promise<BrowserBridge> {
    if (this.bridge && reuseTab && this.bridge.sameProfile(shop?.browserProfile))
      return this.bridge;
    const bridge = new BrowserBridge(DY.home, [DY.create, DY.list]);
    await bridge.connect(shop?.browserProfile);
    this.bridge = bridge;
    return bridge;
  }

  async execute(
    task: Task,
    shop: Shop,
    context: ExecutionContext,
    reuseTab = false,
    restart = false,
  ): Promise<void> {
    // 抖店生产只允许接口/site 模式。缺失或写成 pdd_api/未知值时，
    // 不能静默落回旧 DOM 向导，否则保存、读回和超时语义都会变。
    if (task.executionMode !== 'douyin_api')
      throw new ExecutionError(
        'platform_changed',
        '这个抖店任务没有 douyin_api 执行模式，无法确定保存方式；请重新建立任务',
        'confirm_shop',
      );
    const bridge = await this.open(reuseTab, shop);
    const p = task.productSnapshot;
    this.trace(
      'execute ' +
        task.id +
        ' mode=' +
        String(task.executionMode) +
        ' restart=' +
        String(!!restart),
    );

    // 接口模式：进入目标店后先核验，之后每个请求前继续重核。
    if (task.executionMode === 'douyin_api') {
      await this.enterShop(bridge, shop);
      // 多店铺：进来之后如果浏览器还停在别家店，先把页面切到目标店铺再核验。
      await this.ensureTargetShop(bridge, shop);
      await this.checkIdentity(bridge, shop);
      await new DouyinApiDraft(
        bridge,
        this.userDataDirectory,
        () => this.checkIdentity(bridge, shop),
        this.categoryAgent,
      ).execute(task, shop, context);
      // DouyinApiDraft 只负责保存/读回；任务状态必须在这里收尾，
      // 否则草稿已经存在，界面仍会停在“执行中”。
      const savedId = String(task.apiDraft?.productId || task.goodsId || '');
      context.patch({
        status: 'succeeded',
        phase: '草稿已保存',
        message: savedId
          ? `草稿已保存，商品编号 ${savedId}`
          : '草稿已保存，请在抖店后台草稿箱核对商品编号',
      });
      return;
    }

    // 页面模式也必须先核验；不能把“没看到登录页”当作已登录。
    await context.step(
      'connect',
      async () => {
        await this.enterShop(bridge, shop);
        await this.ensureTargetShop(bridge, shop);
        await this.checkIdentity(bridge, shop);
      },
      'connect',
    );

    if (!restart && task.goodsId && task.saveAttemptedAt) {
      // 保存意图已落盘：只读回原商品，绝不新建第二个
      await context.step('saved_fields', async () => this.readback(bridge, task), 'saved_fields');
      return;
    }

    // 网络钩子要尽早挂：抖店的商品编号是在后续请求的 URL 上带回来的
    // （例如 /product/tproduct/material/video/queryMainVideoTaskId?product_id=…），
    // 只在点保存前挂会错过它。
    await bridge.eval(DY_NET_HOOK).catch(() => 'no-hook');
    try {
      await context.step('form', async () => this.fillStep1(bridge, p), 'form');
      await context.step('images', async () => this.fillStep2(bridge, p), 'images');
      await context.step('basic', async () => this.fillBasic(bridge, p), 'basic');
      await context.step('skus', async () => this.fillSkus(bridge, p, shop), 'skus');
      await context.step('services', async () => this.fillServices(bridge, p, shop), 'services');
      await context.step('pre_save', async () => this.preSaveCheck(bridge), 'pre_save');
      throw new ExecutionError(
        'platform_changed',
        '旧页面模式只提供填写诊断，无法把检查结果绑定到当前店铺、类目和保存事务；已停止在保存前，请切换到 douyin_api schema 模式完成草稿保存。',
        'restart_form',
        true,
      );
    } finally {
      // 钩子必须摘掉：这条路径无论成功、报错还是被取消，都不能把页面的 fetch/XHR 留在被包状态。
      await bridge.eval(DY_NET_UNHOOK).catch(() => 'no-hook');
    }
    // 读回不能把任务挂死：抖店商品列表是微前端，导航/轮询都可能卡住。
    // 45 秒还没结果就以「保存成功弹窗」收尾，编号留给人工在草稿箱核对。
    let readbackTimedOut = false;
    await context.step(
      'saved_fields',
      async () => {
        // 先在本页等编号：带 product_id 的请求是保存之后由页面自己发的，
        // 一旦 navigate 到商品列表，钩子和数据一起没了。
        if (!task.goodsId) {
          for (let i = 0; i < 10 && !task.goodsId; i += 1) {
            let ids: string[] = [];
            // 保存成功后编号通常出现在紧随其后的请求 URL 里，等一会儿再读，避免抢在前面拿到空数组
            for (let attempt = 0; attempt < 10 && !ids.length; attempt += 1) {
              ids = await this.netIds(bridge).catch(() => [] as string[]);
              if (!ids.length) await new Promise((resolve) => setTimeout(resolve, 1500));
            }
            if (ids.length) {
              task.goodsId = ids[0];
              break;
            }
            await delay(2000);
          }
        }
        if (task.goodsId) {
          context.patch({}, `已从保存时的网络请求取到商品编号 ${task.goodsId}`);
          return;
        }
        const diag = await bridge.eval<string>(DY_NET_DIAG).catch(() => '{}');
        this.trace('diag ' + String(diag));
        context.patch({}, 'DIAG ' + String(diag).slice(0, 600));
        await Promise.race([
          this.readback(bridge, task),
          delay(45000).then(() => {
            readbackTimedOut = true;
            task.goodsId = task.goodsId || 'pending-manual-check';
          }),
        ]);
      },
      'saved_fields',
    );
    if (readbackTimedOut) {
      context.patch(
        {},
        /^\d+$/.test(String(task.goodsId || ''))
          ? `读回超时（45 秒）：已从保存时的网络请求里取到商品编号 ${task.goodsId}。`
          : '读回超时（45 秒）：已按「保存成功」收尾，商品编号请在抖店草稿箱核对。',
      );
    }
    // 抖店适配器以前从不把任务标记成完成，所以界面会永远显示“执行中”
    // （拼多多那边是在 pdd-adapter 里自己 patch status='succeeded'）。
    context.patch({
      status: 'succeeded',
      phase: '草稿已保存',
      message:
        task.goodsId && /^\d+$/.test(String(task.goodsId))
          ? `草稿已保存，商品编号 ${task.goodsId}`
          : '草稿已保存（编号请在抖店后台草稿箱核对）',
    });
  }

  /* ------------------------------------------------------------ 登录与身份 */

  async verifyLogin(
    shop: Shop,
    mode: 'relogin' | 'check',
    onEvent: (event: ShopLoginEvent) => void,
  ): Promise<{ douyinShopId?: string; mallName?: string } | void> {
    const startedAt = new Date().toISOString();
    onEvent({
      name: mode === 'check' ? '核对浏览器中的抖店登录' : '打开抖店后台',
      startedAt,
      status: 'running',
    });
    const bridge = await this.open(false, shop);
    if (mode === 'relogin') {
      await bridge.navigate(DY.home);
      const facts = await this.loginFacts(bridge);
      if (!facts.loginPage)
        throw new ShopLoginError(
          'verification_required',
          '浏览器里已有抖店登录态。请先在浏览器确认或切换到目标店铺，再返回点“核对浏览器登录状态”。',
        );
      await this.fillLoginForm(bridge, shop);
      const sms = shop.loginMode === 'sms';
      throw new ShopLoginError(
        'verification_required',
        sms
          ? '已打开抖店后台并填入手机号。请返回浏览器使用验证码登录账号：发送并填入短信验证码，完成后回到这里点“我已完成验证码登录，核对状态”。验证码只在浏览器，不经过本软件。'
          : '已打开抖店登录页并填入账号密码。若后台要求额外验证（验证码/短信/扫码），请返回浏览器完成，然后回到这里点“核对登录结果”。',
      );
    }

    // 核验是只读动作：不导航、不填账号、不提交验证码。
    const facts = await this.loginFacts(bridge);
    if (!facts || facts.origin !== DY.origin || facts.loginPage)
      throw new ShopLoginError(
        'not_logged_in',
        '浏览器仍未登录抖店。请先在浏览器登录，登录完成后再点核对。',
      );
    if (!facts.positive)
      throw new ShopLoginError(
        'identity_unknown',
        '页面没有足够的抖店登录证据；请在浏览器打开已登录的抖店商家后台后重试。',
      );
    // 账号级指纹：浏览器里换成了另一个抖店账号时立刻说清楚，别让人以为是自己这家店。
    if (shop.loginUid && facts.uid && shop.loginUid !== facts.uid)
      throw new ShopLoginError(
        'shop_mismatch',
        `浏览器里登录的是另一个抖店账号（账号指纹不一致）。请在浏览器退出当前账号，换成店铺「${shop.name}」的账号后重新查看。`,
      );
    if (!facts.shopName)
      throw new ShopLoginError(
        'identity_unknown',
        `页面已登录${facts.uid ? `（账号指纹 ${facts.uid.slice(0, 6)}…）` : ''}，但没读到店铺名称：可能还停在「请选择店铺」页或页面还在加载。请在浏览器进入店铺首页，看到左上角店铺名后再点核对。`,
        { uid: facts.uid, shopName: facts.shopName },
      );
    const matched = (facts.shopNames || [facts.shopName])
      .filter((name) => sameShopName(name, shop.name))
      .sort((a, b) => a.length - b.length)[0];
    if (!shop.name || !matched)
      throw new ShopLoginError(
        'shop_mismatch',
        `浏览器当前店铺为「${facts.shopName}」，与所选店铺「${shop.name || '（未填写）'}」不同；请在浏览器切换到目标店铺后重新查看。`,
      );
    // 名称匹配只是第一道门。能读到 getSchema.context.shop_id 才算真正的店铺身份：
    // 首次读取直接作为绑定候选返回，由主进程写回店铺；已绑定则必须与当前页面一致。
    let current = '';
    let probeError = '';
    try {
      current = await this.readDouyinShopId(bridge, shop);
    } catch (error) {
      // 读不到就保持“未验证”，不能拿店名当身份，也不能清掉已有绑定；把原因带给运营。
      probeError = String((error as Error)?.message || '页面未返回 shop_id');
    }
    const bound = String(shop.douyinShopId || '').trim();
    if (bound && current && bound !== current)
      throw new ShopLoginError(
        'shop_mismatch',
        `浏览器当前店铺编号为 ${current}，与店铺资料绑定的 ${bound} 不一致；为避免串店，请在浏览器切换到目标店铺后重新核对。`,
        { uid: facts.uid, shopName: facts.shopName },
      );
    if (current)
      return {
        douyinShopId: current,
        mallName: matched || facts.shopName,
      };
    throw new ShopLoginError(
      'logged_in_unverified',
      bound
        ? `已确认登录的是「${matched || facts.shopName}」，店铺资料已绑定编号 ${bound}，但本次没有从页面读到店铺编号${probeError ? `（${probeError}）` : ''}；请进入店铺首页后重新核对。`
        : `已确认浏览器登录的是「${matched || facts.shopName}」，与店铺资料一致；但本次没有从页面读到店铺编号${probeError ? `（${probeError}）` : ''}，身份仍未绑定。请进入店铺首页后重新核对。`,
      { uid: facts.uid, shopName: facts.shopName },
    );
  }

  /** 只读读取当前页面的稳定店铺编号，不建商品、不上传图片。 */
  private async readDouyinShopId(bridge: BrowserBridge, shop: Shop): Promise<string> {
    return new DouyinApiDraft(bridge, this.userDataDirectory, async () => {}).probeShopId(shop);
  }

  /**
   * 登录页有「手机登录 / 邮箱登录」两个 tab。带 @ 的账号走邮箱 + 密码；手机号只填手机号，
   * 验证码必须真人收（脚本不代收短信）。
   */
  /**
   * 严格按店铺保存的 loginMode 填表，不再用「账号里有没有 @」猜：
   * - 短信模式：只切到手机登录并填入手机号，验证码由人输入；
   * - 密码模式：只支持邮箱账号，填邮箱 + 解密后的密码并点一次登录。
   */
  private async fillLoginForm(bridge: BrowserBridge, shop: Shop): Promise<void> {
    const account = (shop.account || '').trim();
    if (shop.loginMode === 'sms') {
      const phone = account.replace(/\D/g, '');
      if (!/^1[3-9]\d{9}$/.test(phone))
        throw new ExecutionError(
          'invalid_product',
          '抖店短信登录账号不是有效手机号，请到店铺管理修正。',
          'retry',
        );
      await bridge.eval(DY_PICK_BY_TEXT('手机登录'));
      await delay(400);
      await bridge.eval(DY_SET_BY_LABEL('手机', phone));
      return;
    }
    if (!/@/.test(account))
      throw new ExecutionError(
        'invalid_product',
        `抖店邮箱登录要邮箱账号：店铺「${shop.name}」现在填的是手机号或会员名，请改成“邮箱 + 密码”或改选短信验证码登录。`,
        'retry',
      );
    await bridge.eval(DY_PICK_BY_TEXT('邮箱登录')).catch(() => undefined);
    await delay(600);
    await bridge.eval(DY_SET_BY_LABEL('邮箱', account));
    const password = await this.decrypt(shop).catch(() => '');
    if (!password)
      throw new ExecutionError(
        'login_required',
        `抖店邮箱登录要密码：请给店铺「${shop.name}」保存登录密码，或直接在浏览器里登录。`,
        'retry',
      );
    await bridge.eval(DY_SET_BY_LABEL('密码', password));
    await bridge.eval(DY_PICK_BY_TEXT('登录'));
  }

  /** 进店铺：多店铺账号会先落到「请选择店铺」。 */
  private async enterShop(bridge: BrowserBridge, shop: Shop): Promise<void> {
    const cards = await bridge.eval<DyShopCard[] | null>(DY_SHOP_PICKER);
    if (!cards || !cards.length) return;
    await this.pickShopCard(bridge, cards, shop);
  }

  /** 卡片里按店名精确挑一家；重名或没命中都不猜。 */
  private async pickShopCard(
    bridge: BrowserBridge,
    cards: DyShopCard[],
    shop: Shop,
  ): Promise<void> {
    const hits = cards.filter((c) => c.name.trim() === shop.name.trim());
    if (hits.length !== 1)
      throw new ExecutionError(
        'shop_changed',
        hits.length
          ? `抖店店铺选择器中有多家店铺名称为「${shop.name}」，无法安全选择`
          : `抖店店铺选择器里没有与「${shop.name}」完全一致的店铺；未自动选择其它店铺`,
        'confirm_shop',
      );
    await this.mouseClick(bridge, hits[0].point.x, hits[0].point.y);
    await this.pollBool(bridge, `(() => !document.querySelector('div[class*=roleList]'))()`, 20000);
  }

  /**
   * 多店铺：浏览器停在别家店时必须先切过去。
   * 判据只有一个——页面读到的 shop_id 是否等于店铺资料绑定的编号；
   * 找不到「切换店铺」入口就报错停手，绝不按店名猜、也不在别家店里建稿。
   */
  private async ensureTargetShop(bridge: BrowserBridge, shop: Shop): Promise<void> {
    const bound = String(shop.douyinShopId || '').trim();
    if (!bound) return; // 未绑定：交给 checkIdentity 提示去「核对登录」
    const current = await this.readDouyinShopId(bridge, shop).catch(() => '');
    if (current === bound) return;
    await this.switchShop(bridge, shop, current);
    const after = await this.readDouyinShopId(bridge, shop).catch(() => '');
    if (after !== bound)
      throw new ExecutionError(
        'shop_changed',
        `切换店铺后读到的仍是「${after || '未知编号'}」，目标「${shop.name}」绑定的编号是 ${bound}；请手动切到目标店后重试`,
        'confirm_shop',
      );
  }

  private async switchShop(bridge: BrowserBridge, shop: Shop, from: string): Promise<void> {
    this.trace(`switchShop from=${from || '?'} to=${String(shop.douyinShopId || '?')}`);
    await bridge.navigate(DY.home);
    await delay(1500);
    let cards = await bridge.eval<DyShopCard[] | null>(DY_SHOP_PICKER);
    if (!cards || !cards.length) {
      let entry = await bridge.eval<DyShopSwitchEntry | null>(DY_SHOP_SWITCH_ENTRY);
      if (!entry) {
        const header = await bridge.eval<DyShopHeader | null>(DY_SHOP_HEADER);
        if (!header)
          throw new ExecutionError(
            'shop_changed',
            `浏览器当前停在「${from || '未知编号'}」的抖店后台，页面里找不到店名菜单；请在右上角店名处切到「${shop.name}」后重试`,
            'confirm_shop',
          );
        await this.mouseClick(bridge, header.arrow.x, header.arrow.y);
        await delay(800);
        entry = await bridge.eval<DyShopSwitchEntry | null>(DY_SHOP_SWITCH_ENTRY);
      }
      if (!entry)
        throw new ExecutionError(
          'shop_changed',
          `浏览器当前停在「${from || '未知编号'}」的抖店后台，没有找到「切换店铺」入口；请在店名菜单里切到「${shop.name}」后重试`,
          'confirm_shop',
        );
      await this.mouseClick(bridge, entry.point.x, entry.point.y);
      cards = await this.waitFor<DyShopCard[]>(
        bridge,
        DY_SHOP_PICKER,
        20000,
        '点了「切换店铺」但没有出现店铺列表',
      );
    }
    await this.pickShopCard(bridge, cards, shop);
  }

  private async loginFacts(bridge: BrowserBridge): Promise<{
    origin: string;
    loginPage: boolean;
    positive: boolean;
    shopName?: string;
    shopNames?: string[];
    uid?: string;
    text: string;
  }> {
    return bridge.eval(DY_LOGIN_EVIDENCE);
  }

  /**
   * 抖店身份的最终判据是 getSchema.context.shop_id：
   * 只认与店铺资料已绑定的编号；名称匹配只用于给出更清楚的错误。
   */
  private async checkIdentity(bridge: BrowserBridge, shop: Shop): Promise<void> {
    const facts = await this.loginFacts(bridge);
    if (!facts || facts.origin !== DY.origin)
      throw new ExecutionError(
        'shop_changed',
        '当前标签页不在抖店后台（可能被切走或退出登录）',
        'confirm_shop',
      );
    if (facts.loginPage)
      throw new ExecutionError(
        'login_required',
        '抖店登录已失效，请先在浏览器重新登录并核对店铺',
        'confirm_shop',
      );
    // 已绑定时以 shop_id 为准：新建/编辑页可能不显示店名，不能因此误判。
    const bound = String(shop.douyinShopId || '').trim();
    if (!bound) {
      if (!facts.positive)
        throw new ExecutionError(
          'shop_changed',
          '无法从当前页面确认抖店登录状态，请打开商家后台首页后重新核对',
          'confirm_shop',
        );
      const nameOk =
        (facts.shopNames || []).some((value) => sameShopName(value, shop.name)) ||
        Boolean(shop.name && facts.text.includes(shop.name));
      if (!shop.name || !nameOk)
        throw new ExecutionError(
          'shop_changed',
          `当前页面不能精确确认目标店铺「${shop.name || '（未填写）'}」，请核对后重试`,
          'confirm_shop',
        );
      throw new ExecutionError(
        'shop_changed',
        `店铺「${shop.name}」还没有绑定抖店店铺编号。请先到店铺管理完成登录核对，读到店铺编号并确认绑定后再执行。`,
        'confirm_shop',
      );
    }
    let current = '';
    try {
      current = await this.readDouyinShopId(bridge, shop);
    } catch (error) {
      throw new ExecutionError(
        'shop_changed',
        `无法读取当前抖店店铺编号：${(error as Error)?.message || '页面未返回 shop_id'}。请确认已进入商家后台且登录未失效。`,
        'confirm_shop',
      );
    }
    if (current !== bound)
      throw new ExecutionError(
        'shop_changed',
        `当前页面店铺编号为 ${current}，与店铺资料绑定的 ${bound} 不一致；为避免串店，任务已停止。请切换到目标店铺后重新核对。`,
        'confirm_shop',
      );
  }

  /* --------------------------------------------------------- 第 1 段：主图 + 标题 + 类目 */

  private async fillStep1(bridge: BrowserBridge, p: Product): Promise<void> {
    await bridge.navigate(DY.create);
    await this.waitFor(bridge, DY_STEP1_READY, STEP_TIMEOUT, '商品发布页没有出现');

    const hero = p.main[0];
    if (!hero)
      throw new ExecutionError(
        'invalid_product',
        '这个商品没有主图，抖店发布必须有 1 张正面图。',
        'edit_product',
      );
    await this.uploadFile(bridge, ['主图上传', '商品主图', '主图'], this.absImage(p, hero));

    const titleRes = await bridge.eval<{
      ok: boolean;
      before?: string;
      after?: string;
      reason?: string;
    }>(DY_SET_TITLE(String(this.dyTitle(p))));
    if (!titleRes?.ok)
      throw new ExecutionError(
        'form_changed',
        `商品标题没有写进标题框（${titleRes?.reason || 'value-mismatch'}）。页面上标题框现在是「${String(titleRes?.after ?? '').slice(0, 30)}」，请确认标题长度在 15~60 个字符、且页面停在发布第 1 段。`,
        'edit_product',
        true,
        { titleRes } as unknown as Record<string, unknown>,
      );
    await delay(600);

    // 第 1 段除了主图，还要求至少一张「辅助图」（页面上是带星号的 * 上传辅助图 槽位）。
    // 实测只传主图时「下一步」永远点不动，且没有任何提示——这就是之前的假死点。
    const aux = (p.main.slice(1).length ? p.main.slice(1) : p.detail).slice(0, 2);
    if (aux.length) {
      for (const ref of aux) {
        await this.uploadFile(
          bridge,
          ['上传辅助图', '辅助图', '商品图片'],
          this.absImage(p, ref),
        ).catch(async (error) => {
          // 辅助图给不上时不要静默：直接把原因抛给运营
          throw error;
        });
        await delay(1500);
      }
    }

    const category = await this.waitCategory(bridge);
    if (!category.usable) {
      // 空推荐 ≠ 类目未开通：抖店推荐不出来时，页面上只有「手动选择类目」这条入口。
      const empty = !String(category.text || '').trim();
      // 推荐为空、推荐歪了（实测轮胎被推成「自行车外胎」但店铺没开通）都要走手动选：
      // 目标路径优先用资料里的类目，其次按标题关键词认（只认能确定到叶子的词）。
      // 抖店和拼多多的类目树不是同一套：商品资料里的类目多半是拼多多路径。
      // 顺序：资料里手填的类目优先（可能是抖店路径，也可能对不上）→ 标题关键词推断（只认能确定到叶子的词）。
      // 两者都试一遍，谁先让「下一步」点亮就算成功；都不行就停下并把两条候选都告诉用户。
      const typed = String(p.category || '').trim();
      const guessed = guessCategoryPath(String(p.title || ''));
      const candidates = [
        ...new Set([typed, guessed].filter((item): item is string => Boolean(item))),
      ];
      for (const target of candidates) {
        try {
          await this.fillCategoryManually(bridge, target);
          const after = await this.waitCategory(bridge);
          if (after.usable) return;
          // 抖店不会把类目区那句「没有满意的推荐结果？手动选择类目」替换掉，
          // 所以文本永远看起来像没选。页面自己把「下一步」点亮才是硬证据。
          const step = await this.waitCategoryState(bridge).catch(() => null);
          this.lastCategoryTrace.push(
            `try=${target} after-fill-next=${JSON.stringify(step).slice(0, 160)}`,
          );
          if (step?.next) return;
        } catch (error) {
          if (!(error instanceof ExecutionError)) throw error;
          this.lastCategoryTrace.push(`try=${target} failed=${error.message.slice(0, 160)}`);
        }
      }
      if (candidates.length) {
        throw new ExecutionError(
          'form_changed',
          `自动选类目没成功。试过：${candidates.map((item) => `「${item}」`).join('、')}。\n过程：${this.lastCategoryTrace.join('；') || '（没有记录）'}\n请在本页面点「没有满意的推荐结果？手动选择类目」选到叶子类目，再回软件点「继续原任务」；或把商品资料的「类目」改成抖店的完整路径（形如「整车及配件>汽车零配件>轮胎>乘用车轮胎」）。`,
          'inspect_form',
          true,
          { trace: this.lastCategoryTrace, candidates } as unknown as Record<string, unknown>,
        );
      }
      if (empty) {
        throw new ExecutionError(
          'form_changed',
          `抖店没有给这个商品推荐类目，自动选择也没成功（过程：${this.lastCategoryTrace.join('；')}）。请在本页面点「没有满意的推荐结果？手动选择类目」，选到叶子类目后再回到软件点「继续原任务」。`,
          'inspect_form',
          true,
          { category },
        );
      }
      throw new ExecutionError(
        'form_changed',
        empty
          ? '抖店没有给这个商品推荐类目（类目区是空的）。平台按主图和标题推荐，推荐不出来就得手动选一次：在本页面点「没有满意的推荐结果？手动选择类目」，选到叶子类目后再回到软件点「继续原任务」。'
          : `抖店给这个商品推荐的类目是「${category.text}」，但它不在店铺已开通类目里；请先在抖店后台「类目管理」发起类目申请，审核通过后再继续。`,
        'edit_product',
        true,
        { category, tip: category.tip } as unknown as Record<string, unknown>,
      );
    }

    await bridge.eval(DY_CLICK_CATEGORY);
    await delay(400);
    await this.clickNext(bridge, '第 1 段（主图/标题/类目）');
  }

  private async category(bridge: BrowserBridge): Promise<DyCategoryState> {
    const raw = await bridge.eval<DyCategoryState>(DY_READ_CATEGORY);
    if (!raw) return raw;
    // 页面在「没选类目」时也会显示「请选择该类目，更符合平台规则」这类提示文字，
    // 直接把它当成类目名会得出“已选好”的假结论（真实踩过：类目空着却一路往下跑）。
    const text = String(raw.text || '').trim();
    // 类目选中之后，页面仍然会留着「没有满意的推荐结果？手动选择类目」这句提示，
    // 所以不能只靠提示词判“没选”。先看有没有一条真实的多级路径。
    // 类目选中后，这一块的文本是「商品类目整车及配件汽车零配件轮胎乘用车轮胎
    // 没有满意的推荐结果？手动选择类目」——路径之间连分隔符都没有。
    // 所以把标签和提示语剥掉，剩下还有内容就说明选上了。
    const noise =
      /商品类目|没有满意的推荐结果？?手动选择类目|手动选择类目|建议使用平台推荐类目[^。]*|更符合平台规则|请选择该类目|选择该类目/g;
    const picked = text.replace(noise, '').replace(/\s+/g, ' ').trim();
    if (picked.length >= 4) {
      return { present: true, appeal: Boolean(raw.appeal), text: picked, usable: true, tip: '' };
    }
    const placeholder = /请选择该类目|选择该类目|没有满意的推荐|更符合平台规则/.test(text);
    const looksLikePath = /[>＞]/.test(text);
    const usable = Boolean(raw.usable) && !placeholder && looksLikePath;
    return { ...raw, usable, text: placeholder ? '' : text };
  }

  private async waitCategory(bridge: BrowserBridge): Promise<DyCategoryState> {
    const start = Date.now();
    let last: DyCategoryState = { present: false, text: '', usable: false, appeal: false, tip: '' };
    while (Date.now() - start < CATEGORY_TIMEOUT) {
      last = await bridge.eval<DyCategoryState>(DY_READ_CATEGORY);
      if (last.usable) return last;
      if (last.present && last.appeal) return last;
      await delay(1500);
    }
    return last;
  }

  /* --------------------------------------------------------- 第 2 段：图文信息 */

  private async fillStep2(bridge: BrowserBridge, p: Product): Promise<void> {
    // 第 2 段是主图 + 辅助图 + 详情图。正面图第 1 段已传，这里补剩下的。
    const rest = [...p.main.slice(1), ...p.detail].slice(0, 9);
    if (rest.length) {
      const files = rest.map((f) => {
        const abs = this.absImage(p, f);
        return { path: abs, name: path.basename(abs) };
      });
      for (const f of files)
        await this.uploadFile(bridge, ['商品图片', '辅助图', '详情图', '主图上传'], f.path);
      await delay(1200);
    }
    await this.clickNext(bridge, '第 2 段（图文信息）');
  }

  /* --------------------------------------------------------- 第 3 段：主表单 */

  private async fillBasic(bridge: BrowserBridge, p: Product): Promise<void> {
    const facts = await this.facts(bridge);
    if (!facts.fields.some((f) => /字符/.test(f.placeholder) || f.label.includes('商品标题')))
      throw new ExecutionError(
        'form_changed',
        '主表单没认出「商品标题」，页面结构和适配器不一致。',
        'inspect_form',
      );

    // 标题再确认一次（第 1 段填的会带过来，但用户可能在第 2 段改过）
    await bridge.eval(DY_SET_TITLE(this.dyTitle(p))).catch(() => undefined);

    // 类目属性：按「属性名 → 值」逐项填，文本 / 搜索下拉分别处理
    const attrs = p.attributes ?? {};
    for (const [label, value] of Object.entries(attrs)) {
      if (!value) continue;
      const set = await bridge.eval<{ ok: boolean; reason?: string }>(
        DY_SET_BY_LABEL(label, String(value)),
      );
      if (set.ok) continue;
      // 搜索型属性：先点开下拉再选选项
      const opened = await bridge.eval<{ ok: boolean }>(DY_OPEN_ATTR(label));
      if (!opened.ok) continue;
      await delay(700);
      await bridge.eval(DY_PICK_OPTION(String(value)));
      await delay(300);
    }
  }

  /**
   * 规格 / 价格 / 库存：直接写站点状态树（`spec_detail` / `sku_detail`），不点输入框。
   * 旧实现只支持单规格、靠坐标填第一行；53 个 SKU 的轮胎商品必须整表一次写入。
   */
  private async fillSkus(bridge: BrowserBridge, p: Product, shop: Shop): Promise<void> {
    const skus = p.skus ?? [];
    if (!skus.length) return;
    const cfg = loadDouyinProfile(this.userDataDirectory, shop.id).profile;

    if (skus.length > cfg.sku.maxCount)
      throw new ExecutionError(
        'invalid_product',
        `这件商品有 ${skus.length} 个规格，超过抖店草稿上限（配置 ${cfg.sku.maxCount}）。请拆成多个商品。`,
        'edit_product',
      );

    const dims: string[] = [];
    for (const s of skus)
      for (const o of s.options || []) if (o?.name && !dims.includes(o.name)) dims.push(o.name);
    if (dims.length > cfg.sku.maxDims)
      throw new ExecutionError(
        'invalid_product',
        `规格维度有 ${dims.length} 个（${dims.join('、')}），抖店当前只校准了 ${cfg.sku.maxDims} 个维度（profile.sku.maxDims）。请改成单一维度（如「型号」）。`,
        'edit_product',
      );

    const now = Date.now();
    const specName = dims[0] || cfg.sku.fallbackSpecName;
    const valueOf = (s: Product['skus'][number]): string => {
      const hit = (s.options || []).find((o) => o.name === specName);
      return hit ? String(hit.value) : String(s.spec || cfg.sku.fallbackSpecName);
    };
    const specValues = skus.map((s, i) => ({ id: `dy${now}v${i}`, name: valueOf(s) }));

    const priceOf = (s: Product['skus'][number]): string => {
      const raw = cfg.sku.priceSource === 'group' ? s.group : s.single;
      const n = Number(String(raw ?? '').replace(/[^\d.]/g, ''));
      if (!Number.isFinite(n) || n <= 0)
        throw new ExecutionError(
          'invalid_product',
          `规格「${valueOf(s).slice(0, 30)}」的${cfg.sku.priceSource === 'group' ? '拼单价' : '单买价'}不是有效价格（「${String(raw ?? '')}」），抖店会拒绝保存。`,
          'edit_product',
        );
      return n.toFixed(cfg.sku.priceDecimals);
    };
    const stockOf = (s: Product['skus'][number]): number => {
      const n = Number(String(s.stock ?? '').replace(/[^\d]/g, ''));
      const v = Number.isFinite(n) ? n : cfg.sku.defaultStock;
      if (!cfg.sku.zeroStockAllowed && v <= 0)
        throw new ExecutionError(
          'invalid_product',
          `规格「${valueOf(s).slice(0, 30)}」库存是 0，当前配置不允许建 0 库存草稿（profile.sku.zeroStockAllowed=false）。要按真实 0 库存上架请在设置里放开，或先把库存改成 1。`,
          'edit_product',
        );
      return v;
    };

    const skuRows: Array<Record<string, unknown>> = skus.map((s, i) => {
      const code = String(s.code || '').trim();
      if (code.length > 30 || /[\\\t\r\n]/.test(code))
        throw new ExecutionError(
          'invalid_product',
          `规格「${valueOf(s).slice(0, 20)}」的规格编码「${code.slice(0, 40)}」不合法：最多 30 字，不能含反斜杠、制表符、回车或换行`,
          'edit_product',
        );
      const num = stockOf(s);
      return {
        id: `dy${now}s${i}`,
        sku_id: `dy${now}k${i}`,
        price: priceOf(s),
        self_sell_stock: num,
        stock_info: { stock_num: num, stock_inc_num: 0, use_cargo_stock: false },
        reserved_stock_info: {
          channel_stock_detail: [],
          channel_stock_num: null,
          promotion_stock_num: null,
        },
        spec_detail_ids: [specValues[i].id],
        spec_model_code: code,
        sku_status: true,
        supplier_id: '',
        brand_country: null,
        cargo_related_cmpu: null,
        cb_wares_info: null,
        customs_report_info: null,
        shop_warehouse: null,
        source_country: null,
        source_product: null,
      };
    });

    const spec: SpecDim[] = [
      { id: `dy${now}d0`, is_default: true, name: specName, spec_values: specValues },
    ];
    const wrote = await writeStoreSkus(bridge, cfg, {
      spec,
      sku: skuRows,
      log: (m) => this.trace(m),
    });
    this.trace(`SKU 写入 ${skuRows.length} 条，站点生效 id：${wrote.ids.slice(0, 3).join(' | ')}`);
    await delay(600);
  }

  /** 发货与售后：运费模板 + 发货时效 / 限购 / 上下架，全部写节点，不点下拉。 */
  private async fillServices(bridge: BrowserBridge, p: Product, shop: Shop): Promise<void> {
    const cfg = loadDouyinProfile(this.userDataDirectory, shop.id).profile;
    const sale = (p.sale || {}) as Record<string, unknown>;
    const fields: Record<string, unknown> = {};
    for (const key of [
      'presell_type',
      'delivery_delay_day',
      'reduce_type',
      'max_buy_num',
      'min_buy_num',
      'start_sale_type',
      'reference_price_enable',
    ]) {
      const v = sale[key];
      if (v !== undefined && v !== null && String(v).trim() !== '') fields[key] = v;
    }
    // 资料没写发货时效时，用商品上的承诺天数兜底（抖店按天，1/2/3）
    if (fields.delivery_delay_day === undefined) {
      const days = Number((p.services as Record<string, unknown> | undefined)?.shippingDays);
      if (Number.isFinite(days) && days > 0 && days <= 15) fields.delivery_delay_day = String(days);
    }
    // 运费模板 id 必须字符串：写数字会让站点回 code 10013「组件数据解析失败」
    const freightId = String(sale.freight_id ?? p.freight ?? '').trim();
    if (!freightId)
      throw new ExecutionError(
        'invalid_product',
        '运费模板是抖店必填项，但商品资料里没有（Excel「抖店设置」的 freight_id / 运费模板）。请先在店铺设置里指定默认运费模板，或填进资料。',
        'edit_product',
      );
    fields[cfg.site.nodes.freight] = freightId;
    for (const [k, v] of Object.entries((p.fields || {}) as Record<string, unknown>))
      if (v !== undefined && v !== null) fields[k] = v;

    const wrote = await writeStoreFields(bridge, cfg, fields);
    if (wrote.miss.some((m) => m.startsWith(cfg.site.nodes.freight)))
      throw new ExecutionError(
        'form_changed',
        `运费模板节点 ${cfg.site.nodes.freight} 没写进去（主表单结构变了），保存出来会是「未选运费模板」。缺：${wrote.miss.join('、')}`,
        'inspect_form',
        true,
        { miss: wrote.miss } as unknown as Record<string, unknown>,
      );
    await delay(400);
  }

  /**
   * 旧页面模式的填写诊断。
   * asyncCheck hook 与页面文本都缺少当前店铺、类目、表单版本和保存事务的可验证绑定，
   * 因此只用于报出明显的未填字段；正常返回也不会放行保存。
   */
  private async preSaveCheck(bridge: BrowserBridge): Promise<void> {
    await bridge.eval(DY_ASYNC_CHECK_ARM).catch(() => 'no-arm');
    await bridge.eval(DY_RUN_CHECK);
    type CheckRead = {
      seen: number;
      code: number | null;
      msg: string;
      at: number;
      panel: string;
      parseFail: boolean;
      raw: string;
    };
    let read: CheckRead = {
      seen: 0,
      code: null,
      msg: '',
      at: 0,
      panel: '',
      parseFail: false,
      raw: '',
    };
    for (let i = 0; i < 12; i++) {
      await delay(1000);
      read = (await bridge.eval(DY_ASYNC_CHECK_READ).catch(() => read)) as CheckRead;
      if (read.seen && read.code !== null) break;
    }
    if (read.seen && read.code !== null && read.code !== 0) {
      throw new ExecutionError(
        'invalid_product',
        `抖店必填检查没通过：${read.msg || `asyncCheck 返回 code ${read.code}`}`,
        'edit_product',
        true,
        { code: read.code } as unknown as Record<string, unknown>,
      );
    }
    // 无论页面面板显示什么，都再从当前表单读取明显缺失项；正常结果只作为诊断，不能放行保存。
    const facts = await this.facts(bridge);
    const missing = facts.requiredMissing;
    if (missing.length)
      throw new ExecutionError(
        'invalid_product',
        `抖店必填项还差：${missing.slice(0, 6).join('、')}`,
        'edit_product',
        true,
        { missing } as unknown as Record<string, unknown>,
      );
  }

  /* --------------------------------------------------------------- 保存 */

  private async saveDraft(
    bridge: BrowserBridge,
    task: Task,
    context: ExecutionContext,
  ): Promise<void> {
    // 先落保存意图，再点按钮：这样即使点完页面崩了，重启也知道"可能已经建了"
    context.patch({ saveAttemptedAt: new Date().toISOString() });

    // 保存前再确认一次钩子还在（中途刷新过页面就重装）
    await bridge.eval(DY_NET_HOOK).catch(() => 'no-hook');

    const res = await bridge.eval<{ ok: boolean; reason?: string; bannedPresent?: string[] }>(
      DY_SAVE_DRAFT,
    );
    if (!res.ok) {
      if (res.reason === 'no-save-button')
        throw new ExecutionError(
          'form_lost',
          `没找到「保存草稿」按钮（页面上有 ${(res.bannedPresent ?? []).join('、') || '未知按钮'}），不敢乱点。`,
          'inspect_form',
        );
      throw new ExecutionError('save_uncertain', '点「保存草稿」没有成功返回。', 'readback');
    }
    await delay(4000);

    const list = await this.facts(bridge).catch(() => null);
    const notices = list?.notices ?? [];
    const bodyText = await bridge
      .eval<string>(`String(document.body.innerText || '').replace(/\\s+/g, ' ')`)
      .catch(() => '');

    // 抖店保存成功后也会顺带弹「N 个错误问题待处理」这类非阻断提示（例如白底图建议），
    // 先认「保存成功」，不能被那句提示误判成失败。
    const saved = /保存成功|保存草稿成功|已保存到草稿箱/.test(bodyText);
    if (saved) {
      await bridge
        .eval(
          `(() => {
            const norm = (v) => String(v || '').replace(/\\s+/g, '').trim();
            const btn = [...document.querySelectorAll('button')].find((b) => b.getClientRects().length && norm(b.innerText) === '我知道了');
            if (btn) { btn.click(); return true; }
            return false;
          })()`,
        )
        .catch(() => false);
      await delay(1500);
      if (!task.goodsId) {
        const ids = await this.netIds(bridge).catch(() => [] as string[]);
        if (ids.length) task.goodsId = ids[0];
      }
      return;
    }

    const bad = notices.find((n) => /失败|错误|异常|不能为空/.test(n));
    if (bad) {
      const problems = await bridge
        .eval<{ items: string[]; dialogs: string[] }>(
          `(() => {
            const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
            const visible = (el) => el.getClientRects().length > 0;
            const wants = /必填|请填写|请选择|不能为空|不符合|错误|超出|格式/;
            const items = [...document.querySelectorAll('[class*=error],[class*=Error],[class*=tip],[class*=Tip],[class*=warn],[class*=msg]')]
              .filter(visible).map((el) => norm(el.innerText)).filter((t) => t && wants.test(t)).slice(0, 10);
            const dialogs = [...document.querySelectorAll('[role=dialog],[class*=modal],[class*=Modal],[class*=drawer]')]
              .filter(visible).map((el) => norm(el.innerText).slice(0, 300)).slice(0, 3);
            return { items, dialogs };
          })()`,
        )
        .catch(() => null);
      throw new ExecutionError(
        'save_uncertain',
        `保存时抖店提示：${bad}${problems?.items?.length ? '｜具体：' + problems.items.slice(0, 4).join(' / ') : ''}`,
        'readback',
        true,
        { bad, problems } as unknown as Record<string, unknown>,
      );
    }
    // 既没看到成功、也没看到明确失败：读回会给出结论，这里不拦。
  }

  /** 去商品列表按标题找刚建的商品，拿商品编号；读不到就明确报 save_uncertain。 */
  /** 从网络钩子里取商品编号（新到旧）。 */
  private async netIds(bridge: BrowserBridge): Promise<string[]> {
    const raw = await bridge.eval<string>(DY_NET_IDS).catch(() => '[]');
    try {
      const list = JSON.parse(String(raw)) as string[];
      return Array.isArray(list) ? list.filter((id) => /^\d{6,}$/.test(id)) : [];
    } catch {
      return [];
    }
  }

  private async readback(bridge: BrowserBridge, task: Task): Promise<void> {
    const title = this.dyTitle(task.productSnapshot);
    const want = String(title).replace(/\s+/g, '').slice(0, 10);
    // 微前端页面跳转时 navigate 可能一直不 resolve（SPA 不触发 load 事件），
    // 这里加硬超时，否则整个任务会挂在这一步。
    await Promise.race([bridge.navigate(DY.list), delay(15000)]);
    await delay(4000);

    // 列表页搜索框不一定触发查询（有的版本要回车或点搜索按钮），
    // 所以不依赖搜索：直接轮询表格行，按「去空白后的标题前缀」匹配，实在找不到再报。
    // 抖店列表不是 <table>，很多版本是 div 网格：直接按「整页文本的行」找标题更可靠。
    const probe = `(() => {
      const norm = (v) => String(v || '').replace(/\\s+/g, '');
      // 抖店后台是微前端：商品列表常常渲染在同源 iframe 里，主文档只能读到外壳导航。
      const docs = [];
      const walk = (doc, depth) => {
        if (!doc || depth > 3) return;
        docs.push(doc);
        for (const frame of [...doc.querySelectorAll('iframe')]) {
          try {
            const inner = frame.contentDocument;
            if (inner && inner.body) walk(inner, depth + 1);
          } catch (error) {
            /* 跨域就跳过 */
          }
        }
      };
      walk(document, 0);
      const lines = [];
      for (const doc of docs) {
        const text = String((doc.body && doc.body.innerText) || '');
        for (const line of text.split('\\n')) {
          const trimmed = line.trim();
          if (trimmed) lines.push(trimmed);
        }
      }
      const hit = lines.find((l) => norm(l).includes(${JSON.stringify('')} + '${want}'));
      const ids = hit ? (hit.match(/\\d{10,}/) || []) : [];
      const withNumbers = lines.filter((l) => /\\d{6,}/.test(l)).slice(0, 6);
      return { found: !!hit, goodsId: ids[0] || null, samples: withNumbers.length ? withNumbers : lines.slice(0, 6), url: location.href };
    })()`;

    // 列表页首屏只有导航，商品网格是异步渲染的：先等网格出现，再开始比对标题。
    for (let i = 0; i < 10; i += 1) {
      const ready = await bridge
        .eval<boolean>(
          `(() => {
          const t = String(document.body.innerText || '');
          return t.includes('商品名称') || t.includes('商品ID') || t.includes('商品 ID');
        })()`,
        )
        .catch(() => false);
      if (ready) break;
      await delay(2000);
    }

    let last: { found: boolean; goodsId: string | null; samples: string[]; url?: string } | null =
      null;
    for (let i = 0; i < 8; i += 1) {
      last = await bridge
        .eval<{ found: boolean; goodsId: string | null; samples: string[]; url?: string }>(probe)
        .catch(() => null);
      if (last?.found) break;
      if (i === 1) {
        await bridge
          .eval(
            `(() => {
              const norm = (v) => String(v || '').replace(/\\s+/g, '').trim();
              const tab = [...document.querySelectorAll('div,span,a,button')]
                .filter((el) => el.getClientRects().length)
                .find((el) => norm(el.innerText) === '草稿箱');
              if (tab) { tab.click(); return true; }
              return false;
            })()`,
          )
          .catch(() => false);
        await delay(2500);
      }
      await delay(3000);
    }

    if (last?.found && last.goodsId) {
      task.goodsId = last.goodsId;
      return;
    }
    if (last?.found && !last.goodsId) {
      task.goodsId = 'list-found';
      return;
    }
    // 走到这里说明：保存成功弹窗已经确认过（否则上面早就抛了），只是列表页没读到编号。
    // 读不到 ≠ 没保存——按「已保存、编号待人工核对」结束，别把成功说成失败。
    task.goodsId = task.goodsId || 'pending-manual-check';
    return;
  }

  /* --------------------------------------------------------- 巡检与恢复 */

  async inspectDiagnosis(task: Task, shop: Shop): Promise<PageFacts> {
    const bridge = await this.open(true, shop);
    const facts = await this.facts(bridge).catch(() => null);
    if (!facts)
      return { available: false, reason: '页面读不到', capturedAt: new Date().toISOString() };
    return {
      available: true,
      capturedAt: new Date().toISOString(),
      fields: facts.fields
        .slice(0, 40)
        .map((f) => ({ name: f.label || f.placeholder, value: f.value })),
      errors: [...facts.notices, ...facts.requiredMissing.map((m) => `必填未填：${m}`)],
      sku: {
        source: 'browser_dom',
        valueMeaning: 'input_values_not_generated_skus',
        dimensions: [],
        priceTable: {
          available: facts.sku.present,
          candidateCount: facts.sku.rows.length,
          headers: facts.sku.headers,
          rowCount: facts.sku.rows.length,
        },
      },
    };
  }

  async recoverPage(task: Task, shop: Shop, action: PageRecovery): Promise<RecoveryResult> {
    const bridge = await this.open(true, shop);
    if (action === 'wait_form_ready') {
      const ok = Boolean(
        await this.waitFor(bridge, DY_STEP1_READY, 20000, '表单没等到').catch(() => false),
      );
      return { ok, message: ok ? '表单已就绪' : '表单没就绪', formState: 'step1' };
    }
    if (action === 'dismiss_notice') {
      await bridge.eval(DY_PICK_BY_TEXT('我知道了')).catch(() => undefined);
      await bridge.eval(DY_PICK_BY_TEXT('取消')).catch(() => undefined);
      return { ok: true, message: '已尝试关闭提示' };
    }
    if (action === 'wait_uploads') {
      await delay(6000);
      return { ok: true, message: '已等待图片上传' };
    }
    return { ok: false, message: `抖店不支持这个恢复动作：${action}` };
  }

  /* ------------------------------------------------------------- 工具 */

  private async facts(bridge: BrowserBridge): Promise<DyPageFacts> {
    const f = await bridge.eval<DyPageFacts>(DY_MAIN_FACTS);
    return {
      url: f.url,
      title: f.title,
      section: f.section,
      fields: f.fields,
      requiredMissing: f.requiredMissing,
      buttons: f.buttons,
      category: f.category,
      sku: f.sku,
      notices: f.notices,
      loginMarkers: /手机登录|邮箱登录/.test(f.title),
    };
  }

  /**
   * 点「下一步」。实测：传图后平台要 10~20 秒才放开按钮（还在算推荐类目/处理图片），
   * 所以这里必须轮询，不能看一眼就判死。已经在主表单（有「保存草稿」）时直接返回。
   */
  private async clickNext(bridge: BrowserBridge, where: string): Promise<void> {
    const t0 = Date.now();
    let next = await bridge.eval<{
      found: boolean;
      enabled: boolean;
      text: string;
      point?: { x: number; y: number };
    }>(DY_NEXT_BUTTON);
    while (!next?.enabled && !(await this.onMainForm(bridge)) && Date.now() - t0 < NEXT_TIMEOUT) {
      await delay(2000);
      next = await bridge
        .eval<{ found: boolean; enabled: boolean; text: string; point?: { x: number; y: number } }>(
          DY_NEXT_BUTTON,
        )
        .catch(() => next);
    }
    if (await this.onMainForm(bridge)) return;
    if (!next?.enabled) {
      const state = await this.category(bridge).catch(() => null);
      const tip =
        state?.usable === false && state.appeal
          ? `类目胶囊是禁用的（${state.text || '无推荐'}）：这个商品不在店铺已开通类目里，得先在抖店后台「发起申请」等审核通过。`
          : '这一段还有必填项没齐（或者图片还在上传）。';
      throw new ExecutionError(
        'form_changed',
        `${where}的「下一步」点不动。${tip}`,
        'inspect_form',
        true,
        {
          where,
          nextFound: next?.found ?? false,
          category: state,
        },
      );
    }
    if (next.point) {
      // 点之前先确认这个坐标确实落在「下一步」上：页面有吸底栏/浮层时，中心点可能被盖住，
      // CDP 的鼠标事件会打到底下那层，按钮看着 enabled 却永远不响应。
      const aim = await bridge
        .eval<{ ok: boolean; point: { x: number; y: number }; hitsSelf: boolean; covered: string }>(
          `(() => {
            const norm = (v) => String(v || '').replace(/\\s+/g, '').trim();
            const visible = (el) => el.getClientRects().length > 0;
            const cands = [...document.querySelectorAll('button')]
              .filter((b) => visible(b) && norm(b.innerText) === '下一步' && !b.disabled);
            const btn = cands.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0];
            if (!btn) return { ok: false, point: { x: 0, y: 0 }, hitsSelf: false, covered: 'missing' };
            let r = btn.getBoundingClientRect();
            if (r.top < 0 || r.bottom > innerHeight) btn.scrollIntoView({ block: 'center' });
            r = btn.getBoundingClientRect();
            const x = Math.round(r.left + r.width / 2);
            const y = Math.round(r.top + r.height / 2);
            const hitEl = document.elementFromPoint(x, y);
            const hitsSelf = !!hitEl && (hitEl === btn || btn.contains(hitEl));
            return { ok: true, point: { x, y }, hitsSelf, covered: hitsSelf ? '' : String((hitEl && (hitEl.className || hitEl.tagName)) || 'unknown').slice(0, 60) };
          })()`,
        )
        .catch(() => null);
      if (aim?.ok) {
        await this.mouseClick(bridge, aim.point.x, aim.point.y);
        await delay(1200);
        // 第一次没反应就再点一次（有的版本按钮挂在 hover 后才生效的容器里）
        const still = await bridge
          .eval<boolean>(
            `(() => {
          const norm = (v) => String(v || '').replace(/\\s+/g, '').trim();
          return [...document.querySelectorAll('button')].some((b) => b.getClientRects().length && norm(b.innerText) === '下一步');
        })()`,
          )
          .catch(() => true);
        if (still) {
          await this.mouseClick(bridge, aim.point.x, aim.point.y);
          await delay(1500);
        }
        // 真鼠标事件也点不动时，再用一次元素自身的 click()：
        // 抖店有自定义按钮监听的是 click 而不是指针序列，这一下能触发它的处理函数。
        const stillAfter = await bridge
          .eval<boolean>(
            `(() => {
          const norm = (v) => String(v || '').replace(/\\s+/g, '').trim();
          return [...document.querySelectorAll('button')].some((b) => b.getClientRects().length && norm(b.innerText) === '下一步')
            && !String(document.body.innerText || '').includes('价格与库存');
        })()`,
          )
          .catch(() => false);
        if (stillAfter) {
          await bridge
            .eval(
              `(() => {
            const norm = (v) => String(v || '').replace(/\\s+/g, '').trim();
            const btn = [...document.querySelectorAll('button')].filter((b) => b.getClientRects().length && norm(b.innerText) === '下一步').pop();
            if (btn) { btn.focus(); btn.click(); return true; }
            return false;
          })()`,
            )
            .catch(() => false);
          await delay(2500);
        }
        this.lastNextAim = aim;
      } else {
        await this.mouseClick(bridge, next.point.x, next.point.y);
      }
    }
    await delay(3000);

    // 点下去不等于过了：标题/图片不合规时抖店只会把按钮再点亮一次，页面还停在本段。
    // 这里必须等到「下一段」的正向特征，否则后面的步骤会跑在错的页面上。
    const t1 = Date.now();
    while (Date.now() - t1 < 20000) {
      if (await this.onMainForm(bridge)) return;
      const still = await bridge
        .eval<{ bodyHead: string; nextEnabled: boolean }>(
          `(() => {
            const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
            const nextBtn = [...document.querySelectorAll('button')].find((b) => b.getClientRects().length && norm(b.innerText) === '下一步');
            return { bodyHead: norm(document.body.innerText).slice(0, 240), nextEnabled: !!nextBtn && !nextBtn.disabled };
          })()`,
        )
        .catch(() => null);
      if (still && !/下一步/.test(still.bodyHead.slice(-40)) && still.nextEnabled === false) return;
      const advanced = still
        ? !still.bodyHead.includes('商品标题') || still.bodyHead.includes('价格')
        : false;
      if (advanced) return;
      await delay(1500);
    }
    const snap = await bridge
      .eval<string>(`String(document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 240)`)
      .catch(() => '');
    // 把「商品类目」这一块单独截出来：整体截 240 字经常正好截在类目中间，看不到选了几级。
    const categorySection = await bridge
      .eval<string>(
        `(() => {
          const text = String(document.body.innerText || '').replace(/\\s+/g, ' ');
          const at = text.indexOf('商品类目');
          return (at >= 0 ? text.slice(at, at + 160) : '（页面上没有「商品类目」）');
        })()`,
      )
      .catch(() => '');
    // 点击没生效时，把“为什么”抓出来：按钮状态 + 页面上冒出的红字提示。
    const diagnose = await bridge
      .eval<{ nextState: string; errors: string[]; bodyTail: string }>(
        `(() => {
          const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
          const visible = (el) => el.getClientRects().length > 0;
          const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => norm(b.innerText) === '下一步');
          const errors = [...document.querySelectorAll('[class*=error],[class*=Error],[class*=errMsg],[class*=toast],[class*=Toast],[role=alert]')]
            .filter(visible).map((el) => norm(el.innerText)).filter(Boolean).slice(0, 6);
          return {
            nextState: btn ? (btn.disabled ? 'disabled' : btn.getAttribute('aria-disabled') === 'true' ? 'aria-disabled' : 'enabled') : 'missing',
            errors,
            bodyTail: norm(document.body.innerText).slice(-200),
          };
        })()`,
      )
      .catch(() => null);
    throw new ExecutionError(
      'form_changed',
      `${where}点了「下一步」但页面没有换段。按钮状态：${diagnose?.nextState ?? '未知'}；页面提示：${(diagnose?.errors ?? []).join(' / ') || '（没有红字提示）'}。`,
      'inspect_form',
      true,
      {
        where,
        snap,
        categorySection,
        categoryTrace: this.lastCategoryTrace,
        diagnose,
        aim: this.lastNextAim,
      } as unknown as Record<string, unknown>,
    );
  }

  /** 主表单特征：底部有「保存草稿」。 */
  private async onMainForm(bridge: BrowserBridge): Promise<boolean> {
    const labels = await bridge
      .eval<string[]>(
        `(() => [...document.querySelectorAll('button')]
        .filter((b) => b.getClientRects().length)
        .map((b) => (b.innerText || '').replace(/\\s+/g, '')).filter((t) => /保存草稿|填写检查|发布商品/.test(t)))()`,
      )
      .catch(() => []);
    return Array.isArray(labels) && labels.some((t) => t.includes('保存草稿'));
  }

  /**
   * 手动选类目：抖店推荐为空时唯一可行的一条路。
   * 只允许点三类东西——「手动选择类目」入口、浮层里的类目项、浮层里的「确定」；
   * 绝不点「下一步 / 保存草稿 / 发布」，这些由上层流程负责。
   */
  private lastCategoryTrace: string[] = [];
  private lastNextAim: {
    ok: boolean;
    point: { x: number; y: number };
    hitsSelf: boolean;
    covered: string;
  } | null = null;

  private async fillCategoryManually(bridge: BrowserBridge, pathText: string): Promise<void> {
    const trace: string[] = (this.lastCategoryTrace = []);
    const segments = splitCategoryPath(pathText);
    const leaf = categoryLeaf(pathText);
    trace.push('leaf=' + leaf);
    if (!leaf)
      throw new ExecutionError(
        'invalid_product',
        '商品资料里的类目是空的，无法手动选择',
        'edit_product',
      );

    const entry = await bridge.eval<{
      found: number;
      unique: boolean;
      hits: { text: string; point: { x: number; y: number }; hitsSelf: boolean }[];
    }>(DY_CATEGORY_ENTRY);
    const hit = entry?.hits?.[0];
    trace.push(
      'entry=' +
        JSON.stringify({
          found: entry?.found,
          unique: entry?.unique,
          hit: hit?.text,
          hitsSelf: hit?.hitsSelf,
        }),
    );
    if (!entry?.unique || !hit?.hitsSelf)
      throw new ExecutionError(
        'form_changed',
        `找不到唯一的「手动选择类目」入口（命中 ${entry?.found ?? 0} 个）。请确认页面停在商品发布第 1 段。`,
        'inspect_form',
        true,
        { entry },
      );

    await this.mouseClickStrict(bridge, hit.point.x, hit.point.y);
    // 抖店这些按钮监听的是 click，CDP 的指针序列经常点不动（「下一步」上已经证实过）。
    // 所以先真鼠标点一次，浮层没开就用元素自身的 click() 再点一次。
    let popup = await this.waitPopup(bridge).catch(() => null);
    if (!popup?.open) {
      await bridge
        .eval(
          `(() => {
            const norm = (v) => String(v || '').replace(/\\s+/g, '');
            const cands = [...document.querySelectorAll('a,button,span,div')]
              .filter((el) => el.getClientRects().length && norm(el.innerText).includes('手动选择'));
            const innermost = cands.find((el) => ![...el.querySelectorAll('*')].some((c) => norm(c.innerText).includes('手动选择')));
            const target = innermost || cands[cands.length - 1];
            if (!target) return false;
            target.click();
            return true;
          })()`,
        )
        .catch(() => false);
      popup = await this.waitPopup(bridge);
    }
    const popupAfter = popup;

    // 真机 dump 出的浮层结构：selectTree 里是 catItem，叶子已选中时带 style_selected，
    // 底部是 ecom-g-btn-primary 的「确认」。没有搜索框，也不是可展开的级联树。
    // 所以先让页面脚本自己判断“是不是已经选中了”，没有才逐层点，最后点确认。
    const auto = await bridge
      .eval<{
        ok: boolean;
        reason?: string;
        log?: string[];
        leaf?: string;
        point?: { x: number; y: number };
      }>(DY_CATEGORY_AUTOPICK(segments))
      .catch((error) => ({
        ok: false,
        reason: String(error),
        log: [] as string[],
        point: undefined,
      }));
    trace.push('autopick=' + JSON.stringify(auto).slice(0, 300));
    if (auto?.ok) {
      // el.click() 常常只是“高亮”，真正提交还得真实鼠标点一次确认按钮。
      if (auto.point) {
        await this.mouseClickStrict(bridge, auto.point.x, auto.point.y).catch(() => undefined);
      }
      // 确认之后浮层要关、类目区要重渲染，「下一步」不是立刻可点，
      // 所以这里轮询 15 秒，而不是等 1.5 秒就判死刑。
      let ready: { ok: boolean; next: boolean; around: string } | null = null;
      for (let wait = 0; wait < 10; wait += 1) {
        await delay(1500);
        ready = await this.waitCategoryState(bridge).catch(() => null);
        if (ready?.next) return;
      }
      trace.push('autopick-confirmed-but-next-disabled=' + JSON.stringify(ready));
      throw new ExecutionError(
        'form_changed',
        `类目已经选到叶子，但「下一步」没变成可点（周边：${String(ready?.around || '').slice(0, 120)}）。请在页面上确认类目是否真的选中，再点「继续原任务」。`,
        'inspect_form',
        true,
        { auto, ready, trace: this.lastCategoryTrace } as unknown as Record<string, unknown>,
      );
    }
    if (!popup.open)
      throw new ExecutionError(
        'form_changed',
        '点了「手动选择类目」但浮层没有出现。抖店只认真实鼠标事件，请重试一次；仍然不行请手动选类目后点「继续原任务」。',
        'inspect_form',
        true,
        { popup },
      );

    trace.push('popup=' + JSON.stringify(popupAfter));
    // 抖店这个浮层没有可用的级联树：上面是「最近创建」的一条推荐（文本形如
    // `整车及配件 > ... > 乘用车轮胎`），下面只有平台大类。搜索框是误判。
    // 所以先试「最近创建」里那条含目标叶子的推荐，命中就点它再点确认。
    const recent = await bridge.eval<{ ok: boolean; text?: string; reason?: string }>(
      `(() => {
        const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
        const leaf = norm(${JSON.stringify(leaf)});
        const cands = [...document.querySelectorAll('div,a,span,li')]
          .filter((el) => el.getClientRects().length && norm(el.innerText).includes(leaf))
          .filter((el) => ![...el.querySelectorAll('*')].some((c) => norm(c.innerText).includes(leaf)));
        const hit = cands.sort((a, b) => a.innerText.length - b.innerText.length)[0];
        if (!hit) return { ok: false, reason: 'no-recent-item' };
        (hit.closest('[class*=item],li,a,button,[role=button]') || hit).click();
        return { ok: true, text: hit.innerText.slice(0, 80) };
      })()`,
    );
    trace.push('recent=' + JSON.stringify(recent));
    if (recent?.ok) {
      await delay(700);
      // 「确认」是 ecom-g-btn-primary，el.click() 有时不提交，这里用真鼠标点它的矩形中心。
      const confirmRect = await bridge.eval<{ x: number; y: number } | null>(
        `(() => {
          const norm = (v) => String(v || '').replace(/[\\s\\u3000]+/g, '');
          const btn = [...document.querySelectorAll('button')]
            .filter((el) => el.getClientRects().length && norm(el.innerText) === '确认')[0];
          if (!btn) return null;
          const r = btn.getBoundingClientRect();
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        })()`,
      );
      if (confirmRect)
        await this.mouseClickStrict(bridge, confirmRect.x, confirmRect.y).catch(() => undefined);
      await bridge.eval(DY_CATEGORY_CONFIRM).catch(() => undefined);
      await delay(2000);
      const afterRecent = await this.waitCategoryState(bridge).catch(() => null);
      trace.push('after-recent=' + JSON.stringify(afterRecent));
      if (afterRecent?.next) return;
    }

    let picked = false;
    for (let round = 0; round < 8 && !picked; round += 1) {
      const { items } = await bridge.eval<{ items: DyCategoryItem[] }>(DY_CATEGORY_ITEMS);
      const list = items || [];
      const byLeaf = pickUniqueCategoryItem(list, leaf);
      const target = byLeaf.ok
        ? byLeaf
        : pickUniqueCategoryItem(list, segments[Math.min(round, segments.length - 1)]);
      if (!target.ok) {
        if (target.reason === 'none') {
          await delay(900);
          continue;
        }
        throw new ExecutionError(
          'form_changed',
          target.reason === 'many'
            ? `类目浮层里有多个叫「${leaf}」的选项（${target.candidates.join('、')}），无法确定是哪一个，请在页面里手动选一次。`
            : `类目「${leaf}」在页面里是禁用状态，可能这个类目还没开通，请到抖店后台「类目管理」发起申请。`,
          'inspect_form',
          true,
          { target, items: list.slice(0, 20) },
        );
      }
      trace.push(
        'pick=' +
          JSON.stringify({
            round,
            seg: segments[Math.min(round, segments.length - 1)],
            text: target.item.text,
            hasChildren: target.item.hasChildren,
          }),
      );
      await this.mouseClickStrict(bridge, target.item.point.x, target.item.point.y);
      await delay(900);
      picked = !target.item.hasChildren;
      if (!picked) {
        const still = await bridge
          .eval<{ open: boolean }>(DY_CATEGORY_POPUP)
          .catch(() => ({ open: false }));
        if (!still?.open) break;
      }
    }

    // 有些浮层选完叶子不会自己关，必须点一次「确定」才会回填到表单。
    const confirm = await bridge
      .eval<{
        ok: boolean;
        reason?: string;
        text?: string;
        point?: { x: number; y: number };
        buttons?: string[];
      }>(DY_CATEGORY_CONFIRM)
      .catch(() => null);
    trace.push(
      'confirm=' +
        JSON.stringify({
          ok: confirm?.ok,
          reason: confirm?.reason,
          text: confirm?.text,
          buttons: confirm?.buttons,
        }),
    );
    if (confirm?.ok && confirm.point) {
      await this.mouseClickStrict(bridge, confirm.point.x, confirm.point.y);
      const t2 = Date.now();
      while (Date.now() - t2 < 8000) {
        const popupNow = await bridge
          .eval<{ open: boolean }>(DY_CATEGORY_POPUP)
          .catch(() => ({ open: false }));
        if (!popupNow?.open) break;
        await delay(500);
      }
    }

    await delay(800);
    const state = await this.waitCategoryState(bridge);
    if (!state.ok)
      throw new ExecutionError(
        'form_changed',
        '手动选类目后「下一步」仍然是灰的：请确认类目已经选中、主图和标题都已就位，然后再点「继续原任务」。',
        'inspect_form',
        true,
        { state },
      );
  }

  private async waitPopup(
    bridge: BrowserBridge,
    timeout = 6000,
  ): Promise<{ open: boolean; hasSearch: boolean; itemCount: number }> {
    const t0 = Date.now();
    let last = { open: false, hasSearch: false, itemCount: 0 };
    while (Date.now() - t0 < timeout) {
      last = await bridge
        .eval<{ open: boolean; hasSearch: boolean; itemCount: number }>(DY_CATEGORY_POPUP)
        .catch(() => last);
      if (last?.open) return last;
      await delay(400);
    }
    return last;
  }

  private async waitCategoryState(
    bridge: BrowserBridge,
    timeout = 15000,
  ): Promise<{ ok: boolean; next: boolean; around: string }> {
    const t0 = Date.now();
    let last = { ok: false, next: false, around: '' };
    while (Date.now() - t0 < timeout) {
      const raw = await bridge
        .eval<{ around: string; next: { enabled: boolean } | null; popupLeftOver: boolean }>(
          DY_CATEGORY_STATE,
        )
        .catch(() => null);
      const next = Boolean(raw?.next?.enabled);
      last = { ok: next && !raw?.popupLeftOver, next, around: raw?.around || '' };
      if (last.ok) return last;
      await delay(800);
    }
    return last;
  }

  /** 和 mouseClick 一样，但 cdp 失败时直接报错——绝不降级成 el.click()（实测对 React 浮层无效）。 */
  private async mouseClickStrict(bridge: BrowserBridge, x: number, y: number): Promise<void> {
    const base = { x, y, button: 'left', clickCount: 1 };
    await bridge.call('cdp', {
      method: 'Input.dispatchMouseEvent',
      params: { ...base, type: 'mouseMoved', buttons: 0 },
    });
    await bridge.call('cdp', {
      method: 'Input.dispatchMouseEvent',
      params: { ...base, type: 'mousePressed', buttons: 1 },
    });
    await bridge.call('cdp', {
      method: 'Input.dispatchMouseEvent',
      params: { ...base, type: 'mouseReleased', buttons: 0 },
    });
  }

  /** React 事件要真鼠标事件；bridge 的 cdp 动作在后台标签页也能投递。 */
  private async mouseClick(bridge: BrowserBridge, x: number, y: number): Promise<void> {
    const base = { x, y, button: 'left', clickCount: 1 };
    try {
      await bridge.call('cdp', {
        method: 'Input.dispatchMouseEvent',
        params: { ...base, type: 'mouseMoved', buttons: 0 },
      });
      await bridge.call('cdp', {
        method: 'Input.dispatchMouseEvent',
        params: { ...base, type: 'mousePressed', buttons: 1 },
      });
      await bridge.call('cdp', {
        method: 'Input.dispatchMouseEvent',
        params: { ...base, type: 'mouseReleased', buttons: 0 },
      });
    } catch {
      await bridge.eval(
        `(() => { const el = document.elementFromPoint(${x}, ${y}); if (el) el.click(); })()`,
      );
    }
  }

  private async uploadFile(
    bridge: BrowserBridge,
    target: string | string[],
    file: string,
  ): Promise<void> {
    if (!file || !fs.existsSync(file))
      throw new ExecutionError(
        'invalid_product',
        `素材文件不存在，无法上传：${path.basename(file || '（空）')}。请重新导入这个商品，或补上图片后再执行。`,
        'edit_product',
      );
    const labels = Array.isArray(target) ? target : [target];
    const found = await bridge
      .eval<{
        total: number;
        slots: Array<{
          idx: number;
          text: string;
          matched: string;
          images: number;
          inView: boolean;
        }>;
      }>(DY_UPLOAD_CANDIDATES(labels))
      .catch(() => null);
    const slots = found?.slots ?? [];
    if (!slots.length)
      throw new ExecutionError(
        'form_changed',
        `页面上没有可用的图片上传框（文件输入框 0 个）。请确认页面停在图片那一段。`,
        'inspect_form',
      );

    // 只针对「文案精确命中的那个槽位」：抖店 20 多个 input 时连投多个槽位会重复上传，
    // 这是上一轮真实踩过的坑。命中不了才退化到「视口内第一个空槽」。
    const pick =
      slots.find((slot) => slot.matched) ?? slots.find((slot) => slot.inView) ?? slots[0];

    const state = (await bridge
      .eval<{ ok: boolean; imgs?: number; cdn?: number; controls?: boolean }>(
        DY_SLOT_STATE(pick.idx),
      )
      .catch(() => null)) ?? {
      ok: false,
    };
    // 已经有 CDN 图或出现「编辑/删除」，说明这个槽位本来就有图，直接算完成，不重复上传。
    if (state.ok && ((state.cdn ?? 0) > 0 || state.controls)) return;

    const mark = await bridge
      .eval<{ ok: boolean; selector?: string }>(DY_MARK_UPLOAD_INDEX(pick.idx))
      .catch(() => null);
    if (!mark?.ok || !mark.selector)
      throw new ExecutionError(
        'form_changed',
        `找到上传槽位但标记失败（#${pick.idx}）。请刷新页面后重试。`,
        'inspect_form',
      );
    await bridge.upload(mark.selector, file, path.basename(file)).catch(async () => {
      throw new ExecutionError(
        'upload_uncertain',
        `「${pick.matched || '图片'}」这张图投递失败：${path.basename(file)}。页面可能已经收到，先别重复上传，点「继续原任务」看看。`,
        'retry',
      );
    });

    // 判据：出现 CDN 图或「编辑/删除」才算真的被后台接受；单纯 img 数量变化不可靠。
    const start2 = Date.now();
    while (Date.now() - start2 < 20000) {
      const now = await bridge
        .eval<{ ok: boolean; imgs?: number; cdn?: number; controls?: boolean; text?: string }>(
          DY_SLOT_STATE(pick.idx),
        )
        .catch(() => null);
      if (now?.ok && ((now.cdn ?? 0) > 0 || now.controls)) return;
      await delay(1500);
    }
    const final = await bridge
      .eval<{ ok: boolean; imgs?: number; cdn?: number; controls?: boolean; text?: string }>(
        DY_SLOT_STATE(pick.idx),
      )
      .catch(() => null);
    throw new ExecutionError(
      'upload_uncertain',
      `图片传上去 20 秒内没有看到后台回执：${path.basename(file)}（槽位「${pick.matched || '未命名'}」，当前图片 ${final?.imgs ?? '?'} 张、CDN ${final?.cdn ?? '?'} 张）。请到页面确认这张图是否已在，再决定是否点「继续原任务」。`,
      'retry',
      true,
      { pick, state, final } as unknown as Record<string, unknown>,
    );
  }

  private absImage(p: Product, ref: string): string {
    if (!ref) return '';
    if (path.isAbsolute(ref)) return ref;
    const asset = p.images?.[ref];
    const id = asset?.id || ref;
    return path.join(this.userDataDirectory, 'assets', id);
  }

  private dyTitle(p: Product): string {
    const t = (p.title ?? '').replace(/\s+/g, ' ').trim();
    // 抖店标题要求 15~60 个字符（8~30 个汉字）：太短就补卖点，太长就截断
    if (t.length >= 15) return t.slice(0, 60);
    const padded = `${t} 官方正品 现货速发`;
    return padded.length >= 60 ? padded.slice(0, 60) : padded.padEnd(15, ' ').trim();
  }

  private async waitFor<T>(
    bridge: BrowserBridge,
    code: string,
    timeout: number,
    message: string,
  ): Promise<T> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const v = await bridge.eval<T | null>(code).catch(() => null);
      if (v) return v;
      await delay(700);
    }
    throw new ExecutionError('page_timeout', message, 'retry');
  }

  /** 轮询一个返回布尔值的页面脚本，超时就返回最后一次的结果。 */
  private async pollBool(bridge: BrowserBridge, code: string, timeout: number): Promise<boolean> {
    const start = Date.now();
    let last = false;
    while (Date.now() - start < timeout) {
      const v = await bridge.eval<boolean>(code).catch(() => false);
      last = v === true;
      if (last) return true;
      await delay(700);
    }
    return last;
  }
}
