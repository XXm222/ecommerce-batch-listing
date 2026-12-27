import { Store } from './store';
import { normalizeBitBrowserApiUrl } from './bitbrowser-client';
import { normalizeShopListingRule } from '../src/shop-listing-rule';
import { resolveShopName } from '../src/domain';
import {
  accountKey,
  derivableShopName,
  isMaskedAccount,
  normalizePddAccount,
} from '../src/shop-account';
import { accountKind as pddAccountKind } from '../src/shop-account';
import {
  DEFAULT_PLATFORM,
  isPlatformId,
  normalizePlatform,
  platformMeta,
  requireEnabledPlatform,
} from '../src/platforms';
import type { Shop, ShopBrowserProfile, ShopInput } from '../src/types';
const uuid = /^[a-f0-9-]{36}$/i;
export class ShopService {
  constructor(
    private store: Store,
    private encrypt: (password: string) => Promise<string>,
    private isBusy: (id: string) => boolean,
  ) {}
  async save(raw: ShopInput): Promise<Shop> {
    if (
      !raw ||
      typeof raw.name !== 'string' ||
      typeof raw.account !== 'string' ||
      (raw.password !== undefined && typeof raw.password !== 'string')
    )
      throw new Error('店铺资料不正确');
    if (raw.platform !== undefined && !isPlatformId(raw.platform))
      throw new Error('店铺平台不正确');
    // 归一化后入库：全角冒号、尾部真实姓名、零宽字符都不该变成「另一个账号」。
    const account = normalizePddAccount(raw.account);
    const password = raw.password ?? '';
    if (!account || account.length > 100 || password.length > 256)
      throw new Error('请填写有效的登录账号');
    if (isMaskedAccount(account)) throw new Error('登录账号含掩码字符，请填写可登录的完整账号');
    if (raw.id && !uuid.test(raw.id)) throw new Error('店铺标识无效');
    if (raw.id && this.isBusy(raw.id))
      throw new Error('该店铺正在执行任务，请暂停并等待任务结束后再修改');
    const existing = this.store.all<Shop>('shops').find((s) => s.id === raw.id);
    if (raw.id && !existing) throw new Error('店铺不存在，请刷新后重试');
    // 编辑时未选择平台则沿用原平台，避免把已保存的店铺误改成默认平台。
    const platform = isPlatformId(raw.platform)
      ? raw.platform
      : existing
        ? normalizePlatform(existing.platform)
        : DEFAULT_PLATFORM;
    requireEnabledPlatform(platform);
    const accountType = pddAccountKind(account);
    const hasBitBrowser =
      raw.browserProfile?.provider === 'bitbrowser' ||
      Boolean(existing?.browserProfile?.profileId && raw.browserProfile !== null);
    const loginMode =
      platform === 'douyin'
        ? raw.loginMode || existing?.loginMode || (accountType === 'mobile' ? 'sms' : 'password')
        : hasBitBrowser && raw.loginMode === 'sms'
          ? 'sms'
          : 'password';
    if (!['sms', 'password'].includes(loginMode)) throw new Error('登录方式不正确');
    if (
      loginMode === 'sms' &&
      !hasBitBrowser &&
      (platform !== 'douyin' || accountType !== 'mobile')
    )
      throw new Error('短信登录请填写手机号；邮箱账号请选择邮箱密码登录');
    if (loginMode === 'sms' && password)
      throw new Error('免密浏览器态/短信登录不保存密码，请在浏览器窗口中完成登录');
    const name = resolveShopName(
      raw.name,
      account,
      !existing,
      platformMeta(platform).derivesNameFromAccount === true,
      derivableShopName(account),
    );
    if (!platformMeta(platform).allowsSubAccount && account.includes(':'))
      throw new Error(
        `${platformMeta(platform).label}登录账号请填写会员名或手机号，不要使用“店铺名:子账号”格式`,
      );
    // 去重按归一化键：只差全角冒号、大小写或真实姓名的写法视为同一个账号。
    const key = accountKey(account);
    const others = this.store.all<Shop>('shops').filter((s) => s.id !== raw.id);
    const sameAccountShops = others.filter(
      (s) => normalizePlatform(s.platform) === platform && accountKey(s.account) === key,
    );
    if (platform === 'douyin') {
      // 抖店一个手机号可以有多家店，真正的身份是后台店铺编号（douyinShopId）：
      // 编号相同才算重复；两条都还没绑编号时也算重复（否则之后核对会互相抢）。
      const boundId = String(raw.douyinShopId || '').trim();
      const clash = boundId
        ? sameAccountShops.find((s) => String(s.douyinShopId || '').trim() === boundId)
        : sameAccountShops.find((s) => !String(s.douyinShopId || '').trim());
      if (clash)
        throw new Error(
          boundId
            ? `这个抖店店铺（编号 ${boundId}）已经保存过，请编辑「${clash.name}」那条记录`
            : `该手机号已有一条还没绑定编号的抖店记录「${clash.name}」，请先核对登录绑定编号，或直接编辑那条记录`,
        );
    } else if (sameAccountShops.length) throw new Error('该账号已保存，请编辑原店铺');
    // 账号没变（按归一化键比较）时允许留空沿用原密码；绑定了比特浏览器且选浏览器态免密时也不强制密码。
    const smsMode = loginMode === 'sms';
    if (loginMode === 'password' && platform === 'douyin' && accountType === 'mobile' && password)
      throw new Error('手机号只能使用短信验证码登录，请选择短信登录方式');
    if (!smsMode && !password && (!existing || accountKey(existing.account) !== key))
      throw new Error('新增店铺或更换账号时请填写密码');
    if (!smsMode && !password && existing && !existing.credentialsSaved)
      throw new Error('该店铺尚无已保存密码，请填写密码或切换短信登录');
    // 短信登录不应沿用账号之前保存的密码密文；传空串会在同一事务覆盖旧 secret。
    const secret = smsMode
      ? ''
      : password
        ? await this.encrypt(password)
        : existing
          ? this.store.secret(existing.id)
          : '';
    // 账号和平台都没变时，后台绑定继续沿用；换账号或换平台，旧绑定必须作废，
    // 否则新账号第一次核对就会被「绑定不一致」拦住，也可能把旧店身份带进新平台。
    const samePlatform = !!existing && normalizePlatform(existing.platform) === platform;
    const sameAccount = samePlatform && !!existing && accountKey(existing.account) === key;

    let browserProfile: ShopBrowserProfile | undefined;
    if (raw.browserProfile === null) {
      browserProfile = undefined;
    } else if (raw.browserProfile !== undefined) {
      if (raw.browserProfile.provider !== 'bitbrowser') {
        throw new Error('不支持的隔离浏览器类型');
      }
      const profileId = String(raw.browserProfile.profileId || '').trim();
      if (!profileId || profileId.length > 128) {
        throw new Error('请选择有效的比特浏览器窗口');
      }
      const apiUrl = raw.browserProfile.apiUrl
        ? normalizeBitBrowserApiUrl(raw.browserProfile.apiUrl)
        : undefined;
      const profileClash = others.find(
        (s) =>
          normalizePlatform(s.platform) === platform &&
          s.browserProfile?.provider === 'bitbrowser' &&
          s.browserProfile.profileId === profileId,
      );
      if (profileClash) {
        throw new Error(
          `该比特浏览器窗口已绑定到店铺「${profileClash.name}」，请勿在同一平台重复绑定`,
        );
      }
      browserProfile = {
        provider: 'bitbrowser',
        profileId,
        ...(typeof raw.browserProfile.profileSeq === 'number' &&
        Number.isFinite(raw.browserProfile.profileSeq)
          ? { profileSeq: raw.browserProfile.profileSeq }
          : {}),
        ...(typeof raw.browserProfile.profileName === 'string' &&
        raw.browserProfile.profileName.trim()
          ? { profileName: raw.browserProfile.profileName.trim().slice(0, 80) }
          : {}),
        ...(apiUrl ? { apiUrl } : {}),
      };
    } else if (samePlatform) {
      browserProfile = existing?.browserProfile;
    }

    const listingRule =
      raw.listingRule === null
        ? undefined
        : raw.listingRule !== undefined
          ? normalizeShopListingRule(raw.listingRule)
          : samePlatform
            ? existing?.listingRule
            : undefined;

    const shop: Shop = {
      id: existing?.id || crypto.randomUUID(),
      name,
      account,
      credentialsSaved: smsMode ? false : Boolean(password || existing?.credentialsSaved),
      loginMode,
      updatedAt: new Date().toISOString(),
      platform,
      accountKind: pddAccountKind(account),
      mallId: sameAccount ? existing?.mallId : undefined,
      userId: sameAccount ? existing?.userId : undefined,
      boundAt: sameAccount ? existing?.boundAt : undefined,
      installTemplate: sameAccount ? existing?.installTemplate : undefined,
      douyinShopId:
        String(raw.douyinShopId || '').trim() || (sameAccount ? existing?.douyinShopId : undefined),
      douyinBoundAt: sameAccount ? existing?.douyinBoundAt : undefined,
      browserProfile,
      listingRule,
    };
    this.store.saveShop(shop, secret);
    return shop;
  }

  /**
   * 单独绑定、更换或解绑店铺的比特浏览器窗口。
   * 不修改店铺密码、账号或后台身份绑定，仅校验任务互斥与同平台窗口防冲突。
   */
  bindBrowser(shopId: string, rawProfile: ShopBrowserProfile | null): Shop {
    if (!shopId || !uuid.test(shopId)) throw new Error('店铺标识无效');
    if (this.isBusy(shopId)) {
      throw new Error('该店铺正在执行任务，请等待任务结束后再调整浏览器绑定');
    }
    const allShops = this.store.all<Shop>('shops');
    const existing = allShops.find((s) => s.id === shopId);
    if (!existing) throw new Error('店铺不存在，请刷新后重试');
    const platform = normalizePlatform(existing.platform);
    const others = allShops.filter((s) => s.id !== shopId);

    let browserProfile: ShopBrowserProfile | undefined;
    if (rawProfile !== null) {
      if (rawProfile.provider !== 'bitbrowser') {
        throw new Error('不支持的隔离浏览器类型');
      }
      const profileId = String(rawProfile.profileId || '').trim();
      if (!profileId || profileId.length > 128) {
        throw new Error('请选择有效的比特浏览器窗口');
      }
      const apiUrl = rawProfile.apiUrl ? normalizeBitBrowserApiUrl(rawProfile.apiUrl) : undefined;
      const profileClash = others.find(
        (s) =>
          normalizePlatform(s.platform) === platform &&
          s.browserProfile?.provider === 'bitbrowser' &&
          s.browserProfile.profileId === profileId,
      );
      if (profileClash) {
        throw new Error(
          `该比特浏览器窗口已绑定到店铺「${profileClash.name}」，请勿在同一平台重复绑定`,
        );
      }
      browserProfile = {
        provider: 'bitbrowser',
        profileId,
        ...(typeof rawProfile.profileSeq === 'number' && Number.isFinite(rawProfile.profileSeq)
          ? { profileSeq: rawProfile.profileSeq }
          : {}),
        ...(typeof rawProfile.profileName === 'string' && rawProfile.profileName.trim()
          ? { profileName: rawProfile.profileName.trim().slice(0, 80) }
          : {}),
        ...(apiUrl ? { apiUrl } : {}),
      };
    }

    const updated: Shop = {
      ...existing,
      browserProfile,
      updatedAt: new Date().toISOString(),
    };
    this.store.saveShop(updated, this.store.secret(existing.id));
    return updated;
  }
}
