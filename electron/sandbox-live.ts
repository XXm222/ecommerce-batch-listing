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

export async function runLiveReadCheck(options: {
  douyinShopId?: string;
  timeoutMs?: number;
}): Promise<SandboxCheck[]> {
  const bridge = new BrowserBridge('https://fxg.jinritemai.com/');
  const timeout = options.timeoutMs ?? 25000;
  try {
    await bridge.connect();
    const tab = await bridge.navigate(LIST_URL, { newTab: true });
    // 页面加载 + 站点运行时挂载大约 2~3 秒；这里用固定等待，避免依赖桥接对原始类型的包装。
    await delay(2600);
    void tab;
    const raw = await bridge.eval<string>(READ_SCRIPT, timeout);
    const facts = parseLiveRead(raw);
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
