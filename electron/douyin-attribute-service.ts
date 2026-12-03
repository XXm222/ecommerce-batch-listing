import { BrowserBridge } from './browser-bridge';
import { attributeRowsFromSchema, type DouyinAttributeRow } from './douyin-attribute-sheet';

const ORIGIN = 'https://fxg.jinritemai.com';

/**
 * 只读拉取某个叶子类目的属性清单。
 *
 * 走页面上下文 fetch：getSchema 需要 sdk-glue 在页面里补签名，Node 侧直连拿不到。
 * 这里不改页面、不建表、不保存，只读一次 schema。
 */
export async function fetchCategoryAttributes(categoryId: string): Promise<DouyinAttributeRow[]> {
  const id = String(categoryId || '').trim();
  if (!/^\d+$/.test(id)) throw new Error('请先选择类目，类目编号只能是数字');

  const bridge = new BrowserBridge(`${ORIGIN}/ffa/g/list`);
  await bridge.connect();
  await bridge.navigate(`${ORIGIN}/ffa/mshop/home`);

  const script = `(async (categoryId) => {
    const res = await fetch('/product/tproduct/getSchema?category_id=' + encodeURIComponent(categoryId) + '&appid=1', {
      credentials: 'include',
    });
    const body = await res.text();
    return JSON.stringify({ status: res.status, body });
  })(${JSON.stringify(id)})`;

  const raw = await bridge.eval<string>(script, 60000);
  const outer = JSON.parse(String(raw)) as { status?: number; body?: string };
  if (outer.status !== 200) {
    throw new Error(
      `抖店后台返回 HTTP ${outer.status ?? '未知'}。请先在浏览器里登录抖店后台并确认能打开商品发布页。`,
    );
  }
  const json = JSON.parse(String(outer.body || '{}')) as {
    code?: number;
    errno?: number;
    msg?: string;
    data?: unknown;
  };
  if (json.code !== 0 && json.errno !== 0) {
    throw new Error(`抖店返回「${json.msg || '未知错误'}」，请确认这个类目在店铺里已开通且是叶子类目。`);
  }

  const rows = attributeRowsFromSchema(json);
  if (!rows.length) throw new Error('这个类目没有返回属性，请确认选的是最末一级类目');
  return rows;
}
