import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { BrowserBridge } from './browser-bridge';
import { DouyinApiDraft } from './platforms/douyin-api-draft';
import type { ExecutionContext } from './execution';
import type { Product, Shop, Task } from '../src/types';

/** 与隔离测试页共用同一种结果结构（结构相同即可，避免反向依赖）。 */
export type DraftCheck = {
  id: string;
  title: string;
  level: 'S' | 'A' | 'B';
  status: 'pass' | 'fail' | 'skip';
  detail: string;
  evidence?: string;
};

/** 生成一张纯色 PNG：抖店上传要求图片能正常解码，1x1 的占位图会被拒。 */
export function solidPng(size: number, rgb: [number, number, number]): Buffer {
  const crcTable: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const line = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) {
    line[1 + x * 3] = rgb[0];
    line[2 + x * 3] = rgb[1];
    line[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: size }, () => line));

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 真建一条草稿 → 读回 → 删掉。全程用后台接口，不点页面按钮。 */
export async function runDraftLifecycleCheck(input: {
  shop: Shop;
  directory: string;
  timeoutMs?: number;
}): Promise<DraftCheck[]> {
  const { shop, directory } = input;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-check-'));
  const bridge = new BrowserBridge('https://fxg.jinritemai.com/');
  const checks: DraftCheck[] = [];
  let goodsId = '';

  const context: ExecutionContext = {
    patch: (values: Partial<Task>) => {
      if ((values as { goodsId?: string }).goodsId) goodsId = String(values.goodsId);
    },
    step: async <T>(_name: string, fn: () => Promise<T>) => fn(),
    guard: () => undefined,
  };

  try {
    const images = [1, 2, 3].map((index) => {
      const file = path.join(work, `auto-${index}.png`);
      fs.writeFileSync(file, solidPng(800, [0x1f + index * 8, 0x2a, 0x37]));
      return file;
    });

    await bridge.connect();
    // 页面内 fetch 需要站在抖店域上，否则类目/接口请求拿不到登录态。
    await bridge.navigate('https://fxg.jinritemai.com/ffa/g/create', { newTab: true });
    await new Promise((resolve) => setTimeout(resolve, 3200));
    const api = new DouyinApiDraft(bridge, directory, async () => {
      const observed = await api.probeShopId(shop);
      const bound = String(shop.douyinShopId || '').trim();
      if (bound && observed !== bound)
        throw Error(`店铺编号不一致：后台 ${observed}，记录 ${bound}，疑似串店`);
    });

    const stamp = Date.now().toString().slice(-6);
    const product = {
      id: `sandbox-${stamp}`,
      title: `测试勿动 自动校验 玲珑轮胎 195/65R15 91H 乘用车轮胎`,
      category: '整车及配件 > 汽车零配件 > 轮胎 > 乘用车轮胎',
      brand: 'Dunlop/邓禄普',
      skus: [{ spec: '195/65R15 91H', price: 199, stock: 5, code: `AUTO-${stamp}` }],
      main: images,
      detail: [],
      images: {},
      attributes: {
        型号: `LT-1956515`,
        品牌: 'Dunlop/邓禄普',
        产地: '中国大陆',
        花纹: '静音舒适',
        规格: '195/65R15',
        负荷指数: '91',
        速度级别: 'H',
        扁平比: '65%',
        轮网直径: '15',
      },
    } as unknown as Product;

    const task = {
      id: `sandbox-task-${stamp}`,
      status: 'running',
      productSnapshot: product,
      shopId: shop.id,
    } as unknown as Task;

    const started = Date.now();
    await api.execute(task, shop, context, {});
    const created = goodsId;
    checks.push({
      id: 'E-DRAFT',
      title: '真店建草稿',
      level: 'A',
      status: created ? 'pass' : 'fail',
      detail: created
        ? `已在「${shop.name}」建出草稿 ${created}，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`
        : '接口返回成功，但没拿到商品编号（读回通道可能没回填）',
      evidence: created ? `product_id ${created}` : undefined,
    });

    if (!created) return checks;

    // 列表有索引延迟：刚保存完立刻查常常是 0 条，实测 5~15 秒后才出现。
    let listed = { total: 0, rows: [] as { productId: string; name: string; status: number }[] };
    let hit: { productId: string; name: string; status: number } | undefined;
    for (let attempt = 0; attempt < 8 && !hit; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 2500));
      listed = await api.listDrafts(shop, context, { size: 100 });
      hit = listed.rows.find((row) => row.productId === created);
    }
    checks.push({
      id: 'E-DRAFT-READ',
      title: '草稿读回核对',
      level: 'A',
      status: hit ? 'pass' : 'fail',
      detail: hit
        ? `草稿列表里读到了它，状态 ${hit.status}，名称「${hit.name}」`
        : `草稿列表（共 ${listed.total} 条）等了 20 秒仍没找到刚建的这条：可能是列表索引更慢，或草稿其实没落库`,
      evidence: hit ? `total ${listed.total} / 命中 ${hit.productId}` : `total ${listed.total}`,
    });

    const removed = await api.deleteDrafts(shop, context, [created]);
    checks.push({
      id: 'E-DELETE',
      title: '草稿清理',
      level: 'A',
      status: removed.gone.includes(created) ? 'pass' : 'fail',
      detail: removed.gone.includes(created)
        ? `已删除，前后草稿数 ${removed.before} → ${removed.after}`
        : `没删掉：${removed.decided.map((d) => `${d.productId} ${d.action} ${d.reason}`).join('；')}`,
      evidence: `gone ${removed.gone.join(',') || '-'} / remain ${removed.remain.join(',') || '-'}`,
    });
    return checks;
  } catch (error) {
    checks.push({
      id: 'E-DRAFT',
      title: '真店建草稿',
      level: 'A',
      status: 'fail',
      detail: `建草稿失败：${(error as Error).message}`,
    });
    if (goodsId) {
      try {
        const api = new DouyinApiDraft(bridge, directory, async () => undefined);
        const removed = await api.deleteDrafts(shop, context, [goodsId]);
        checks.push({
          id: 'E-DELETE',
          title: '草稿清理',
          level: 'A',
          status: removed.gone.includes(goodsId) ? 'pass' : 'fail',
          detail: removed.gone.includes(goodsId)
            ? `失败后已回收草稿 ${goodsId}`
            : `回收失败，请手工删掉草稿 ${goodsId}`,
        });
      } catch (cleanup) {
        checks.push({
          id: 'E-DELETE',
          title: '草稿清理',
          level: 'A',
          status: 'fail',
          detail: `回收草稿失败：${(cleanup as Error).message}（草稿 ${goodsId} 可能还在）`,
        });
      }
    }
    return checks;
  } finally {
    await bridge.closeTab();
    try {
      fs.rmSync(work, { recursive: true, force: true });
    } catch {
      /* 临时目录删不掉不影响结论 */
    }
  }
}
