import type { SandboxCheck } from '../src/types';
import { BrowserBridge, delay } from './browser-bridge';

/**
 * 真店只读校验（E-READ / E-ID）。
 *
 * 只做三件事：连上本机连接服务、打开抖店商品列表页、在页面上下文里 **GET** 两个只读接口
 * （在售商品列表首页、店铺资质信息）。**不点任何按钮、不写任何数据、不调用保存/发布接口。**
 *
 * 需要登录态才有意义：没登录会落到 200 的登录页或返回业务错误，此时如实标成「跳过」。
 */

const LIST_URL = 'https://fxg.jinritemai.com/ffa/g/list';
const LIST_API = '/product/tproduct/list?page=0&pageSize=1&tab=onSale&draft_status=0&appid=1';
const SHOP_API = '/center/qualification/shop/info?version=1';

export type LiveReadFacts = {
  total: number | null;
  code: number | null;
  shopName: string | null;
  shopId: string | null;
};

/** 页面里跑的只读脚本：只 GET，返回归一化后的 JSON 字符串。 */
const READ_SCRIPT = `Promise.all([
  fetch(${JSON.stringify(LIST_API)}, { credentials: 'include' })
    .then((res) => res.json().catch(() => null))
    .catch(() => null),
  fetch(${JSON.stringify(SHOP_API)}, { credentials: 'include' })
    .then((res) => res.json().catch(() => null))
    .catch(() => null),
]).then(([list, shop]) => {
  const rows = list && Array.isArray(list.data) ? list.data : [];
  const info = shop && shop.data ? shop.data : null;
  return JSON.stringify({
    list: {
      code: list && typeof list.code === 'number' ? list.code : null,
      total: list && typeof list.total === 'number' ? list.total : null,
      firstShopId: rows[0] && rows[0].shop_id != null ? String(rows[0].shop_id) : null,
    },
    shop: {
      name: info && info.shop_name ? String(info.shop_name) : null,
      id: info && info.shop_id != null ? String(info.shop_id) : null,
    },
  });
})`;

/** 纯函数：把页面返回的原始结果归一化，方便断言与复用。 */
export function parseLiveRead(raw: unknown): LiveReadFacts {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const root = (value && typeof value === 'object' ? value : {}) as {
    list?: { code?: unknown; total?: unknown; firstShopId?: unknown };
    shop?: { name?: unknown; id?: unknown };
  };
  const num = (input: unknown) => (typeof input === 'number' && Number.isFinite(input) ? input : null);
  const str = (input: unknown) => (typeof input === 'string' && input.trim() ? input.trim() : null);
  return {
    code: num(root.list?.code),
    total: num(root.list?.total),
    shopName: str(root.shop?.name),
    shopId: str(root.shop?.id) ?? str(root.list?.firstShopId),
  };
}

export type IdentityVerdict = { ok: boolean; observed: string | null; expected: string; detail: string };

/**
 * 纯函数：把「后台实际店铺编号」与「记录里绑定的编号」对一遍。
 *
 * 这条就是防止串店的关键断言：编号不同说明当前登录的是另一家店，绝不能继续执行。
 */
export function compareShopIdentity(
  observed: string | null,
  expected: string | null | undefined,
): IdentityVerdict {
  const want = String(expected ?? '').trim();
  const got = String(observed ?? '').trim();
  if (!got) return { ok: false, observed: null, expected: want, detail: '读不到当前登录店铺的编号' };
  if (!want) return { ok: false, observed: got, expected: '', detail: `记录里还没绑定编号（后台是 ${got}）` };
  if (got === want) return { ok: true, observed: got, expected: want, detail: `编号一致（${got}）` };
  return { ok: false, observed: got, expected: want, detail: `编号不一致：后台 ${got}，记录 ${want}，疑似串店` };
}

/** 只读读取一次后台事实：打开列表页（只 GET 两个接口），不点任何按钮。 */
async function readFacts(timeoutMs: number): Promise<LiveReadFacts> {
  const bridge = new BrowserBridge('https://fxg.jinritemai.com/');
  await bridge.connect();
  try {
    await bridge.navigate(LIST_URL, { newTab: true });
    // 页面加载 + 站点运行时挂载大约 2~3 秒；固定等待，避免依赖桥接对原始类型的包装。
    await delay(2600);
    const raw = await bridge.eval<string>(READ_SCRIPT, timeoutMs);
    return parseLiveRead(raw);
  } finally {
    await bridge.closeTab();
  }
}

export async function runLiveReadCheck(options: {
  douyinShopId?: string;
  timeoutMs?: number;
}): Promise<SandboxCheck[]> {
  try {
    const facts = await readFacts(options.timeoutMs ?? 25000);
    const checks: SandboxCheck[] = [];

    if (facts.code === 0 && facts.total !== null) {
      checks.push({
        id: 'E-READ',
        title: '真店只读校验（在售商品列表）',
        level: 'A',
        status: 'pass',
        detail: `只读接口正常，在售 ${facts.total} 件${facts.shopName ? `；店铺「${facts.shopName}」` : ''}`,
        evidence: `GET ${LIST_API} → code ${facts.code} / total ${facts.total}`,
      });
    } else {
      checks.push({
        id: 'E-READ',
        title: '真店只读校验（在售商品列表）',
        level: 'A',
        status: 'skip',
        detail: '接口没返回正常数据：可能没登录抖店，或当前账号没有商品权限',
      });
    }

    const verdict = compareShopIdentity(facts.shopId, options.douyinShopId);
    checks.push({
      id: 'E-ID',
      title: '店铺编号核对（防串店）',
      level: 'S',
      status: verdict.ok ? 'pass' : 'fail',
      detail: verdict.detail,
      evidence: facts.shopName ? `后台店铺名：${facts.shopName}` : undefined,
    });
    return checks;
  } catch (error) {
    return [
      {
        id: 'E-READ',
        title: '真店只读校验（在售商品列表）',
        level: 'A',
        status: 'skip',
        detail: `连不上浏览器会话：${(error as Error).message}`,
      },
    ];
  }
}

/** 反向验证用的假编号：与真实编号必然不同，用来证明「不一致真的会被拦」。 */
export function fabricatedShopId(observed: string | null): string {
  const base = String(observed ?? '').trim();
  return base ? `${base}-negative` : '0';
}

/**
 * D-01 串店防护的反向验证：拿真实编号照常核对（必须通过），
 * 再拿一个必然不等的假编号核对一次（必须被判「疑似串店」）。
 *
 * 全程只 GET 两个只读接口，不改记录、不改后台数据、不点按钮。
 */
export async function runIdentityGuardCheck(options: {
  douyinShopId?: string;
  timeoutMs?: number;
}): Promise<SandboxCheck[]> {
  try {
    const facts = await readFacts(options.timeoutMs ?? 25000);
    if (!facts.shopId) {
      return [
        {
          id: 'D-01',
          title: '串店防护反向验证',
          level: 'S',
          status: 'skip',
          detail: '读不到后台店铺编号（未登录或没有商品权限），这条只能等登录后再跑',
        },
      ];
    }

    const real = compareShopIdentity(facts.shopId, options.douyinShopId);
    const fake = compareShopIdentity(facts.shopId, fabricatedShopId(facts.shopId));
    const blocked = !fake.ok && /串店/.test(fake.detail);
    const checks: SandboxCheck[] = [
      {
        id: 'D-01',
        title: '串店防护反向验证',
        level: 'S',
        status: blocked && real.ok ? 'pass' : 'fail',
        detail: blocked
          ? real.ok
            ? `真实编号放行、假编号被拦住：${fake.detail}`
            : `不一致确实被拦住，但真实编号也没通过（${real.detail}），先核对绑定`
          : `不一致没有被判成串店，防护可能失效：${fake.detail}`,
        evidence: `后台编号 ${facts.shopId}；真实绑定 ${real.expected || '未绑定'}；假编号 ${fabricatedShopId(facts.shopId)}`,
      },
    ];
    return checks;
  } catch (error) {
    return [
      {
        id: 'D-01',
        title: '串店防护反向验证',
        level: 'S',
        status: 'skip',
        detail: `连不上浏览器会话：${(error as Error).message}`,
      },
    ];
  }
}
