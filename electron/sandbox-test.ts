import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Product, SandboxCheck, SandboxReport, SandboxStatus, Shop } from '../src/types';
import { BrowserBridge, setBridgeGate } from './browser-bridge';
import { attributeRowsFromSchema, attributeSheetWorkbook } from './douyin-attribute-sheet';
import { imageExtension, imageUrlOf } from './douyin-collector';
import { collectEnvironment } from './env-check';
import { parseWorkbook } from './importer';
import { Store } from './store';
import { exportProductWorkbook } from './workbook-export';

/**
 * 隔离测试：在临时目录里跑一遍「不碰真实店铺、不碰真实资料库」的自检。
 *
 * 硬约定：
 * - 只读本地文件与内存数据，**不发出任何网络请求**（桥接那条也只在闸门处就被拦下）；
 * - 所有写盘只落在 `os.tmpdir()` 下的临时目录，结束后删掉；
 * - 不打开真实数据库、不改真实配置、不读取店铺密码。
 */

const DOUYIN_TEMPLATE = '抖店商品资料模板.xlsx';
const DOUYIN_SAMPLE = '抖店商品资料示例.xlsx';

/** 造一条最小可用资料：抖店模板、单规格、无图片，保证导出->导入可闭环。 */
export function sandboxProduct(): Product {
  return {
    id: 'sandbox-product',
    code: 'SANDBOX-001',
    title: '隔离测试 玲珑轮胎 195/65R15 91H 乘用车轮胎',
    category: '整车及配件 > 汽车零配件 > 轮胎 > 乘用车轮胎',
    brand: '玲珑',
    material: '',
    audience: '',
    foldable: '',
    reference: '259',
    skuCode: '',
    discount: '239',
    shipping: '',
    freight: '7月运费模板',
    expectedShop: '隔离测试店铺',
    demo: false,
    source: 'sandbox',
    templateFormat: '运营模板 v3',
    main: [],
    detail: [],
    images: {},
    skus: [
      {
        spec: '默认',
        group: '239',
        single: '259',
        stock: '12',
        code: 'SANDBOX-001-01',
      },
    ],
  };
}

const pass = (id: string, title: string, level: SandboxCheck['level'], detail: string, evidence?: string): SandboxCheck => ({
  id,
  title,
  level,
  status: 'pass',
  detail,
  evidence,
});

const fail = (id: string, title: string, level: SandboxCheck['level'], detail: string): SandboxCheck => ({
  id,
  title,
  level,
  status: 'fail',
  detail,
});

const skip = (id: string, title: string, level: SandboxCheck['level'], detail: string): SandboxCheck => ({
  id,
  title,
  level,
  status: 'skip',
  detail,
});

async function checkEnvironment(userData: string): Promise<SandboxCheck> {
  const report = await collectEnvironment(userData);
  const problems = report.items.filter((item) => item.status !== 'ok');
  const detail = report.items
    .map((item) => `${item.label}：${item.status === 'ok' ? '正常' : item.detail}`)
    .join('；');
  // 环境这类问题是最常见的「换台电脑就不动」，隔离测试里必须显式看到。
  if (report.verdict === 'fail') return fail('T-ENV', '运行环境', 'S', detail);
  return pass(
    'T-ENV',
    '运行环境',
    'S',
    problems.length ? `有 ${problems.length} 项需要注意` : '全部正常',
    detail,
  );
}

async function checkTemplates(templates: string): Promise<SandboxCheck[]> {
  const checks: SandboxCheck[] = [];
  const blank = path.join(templates, DOUYIN_TEMPLATE);
  const sample = path.join(templates, DOUYIN_SAMPLE);
  try {
    for (const file of [blank, sample]) if (!fs.existsSync(file)) throw Error(`缺少安装包内的 ${path.basename(file)}`);
    const blankProducts = await parseWorkbook(blank);
    const sampleProducts = await parseWorkbook(sample);
    // 空白模板允许解析出「空行商品」（后台会当场拦），但不能有任何可用字段。
    const usable = blankProducts.filter((p) => p.code.trim() || p.title.trim() || p.skus.length);
    if (usable.length) throw Error(`空白模板解析出了可用商品 ${usable.length} 条，说明模板里混进了数据行`);
    const sampleSkus = sampleProducts.reduce((sum, p) => sum + p.skus.length, 0);
    if (!sampleProducts.length || !sampleSkus) throw Error('示例模板解析不出商品或规格');
    checks.push(
      pass(
        'T-TPL',
        '内置模板能被解析',
        'A',
        `空白模板 0 条商品；示例模板 ${sampleProducts.length} 条商品、${sampleSkus} 个规格`,
      ),
    );
  } catch (error) {
    checks.push(fail('T-TPL', '内置模板能被解析', 'A', (error as Error).message));
  }
  return checks;
}

async function checkRoundTrip(templates: string, workspace: string): Promise<SandboxCheck> {
  try {
    const product = sandboxProduct();
    const bytes = await exportProductWorkbook(
      product,
      path.join(templates, DOUYIN_TEMPLATE),
      path.join(workspace, 'assets'),
    );
    const file = path.join(workspace, 'roundtrip.xlsx');
    fs.writeFileSync(file, bytes);
    const [back] = await parseWorkbook(file);
    if (!back) throw Error('导出的 Excel 再导入后没有任何商品');
    const problems: string[] = [];
    if (back.code.trim() !== product.code) problems.push(`商品编码 ${back.code || '空'}≠${product.code}`);
    if (back.title.trim() !== product.title) problems.push(`标题不一致（${back.title.length} 字）`);
    if (back.skus.length !== product.skus.length) problems.push(`规格数 ${back.skus.length}≠${product.skus.length}`);
    const sku = back.skus[0];
    if (sku && sku.group !== product.skus[0].group) problems.push(`拼单价 ${sku.group || '空'}≠${product.skus[0].group}`);
    if (sku && sku.stock !== product.skus[0].stock) problems.push(`库存 ${sku.stock || '空'}≠${product.skus[0].stock}`);
    if (problems.length) return fail('T-XLSX', '资料导出再导入不丢字段', 'A', problems.join('；'));
    return pass(
      'T-XLSX',
      '资料导出再导入不丢字段',
      'A',
      `编码、标题、规格、价格、库存一致（${bytes.length} 字节）`,
    );
  } catch (error) {
    return fail('T-XLSX', '资料导出再导入不丢字段', 'A', (error as Error).message);
  }
}

function checkAttributeSheet(): SandboxCheck {
  // 用一份最小的 schema 形状，验证「属性区表格」的生成规则本身没坏。
  const schema = {
    data: {
      model: {
        category_properties: {
          items: [
            {
              id: '93',
              label: '规格',
              required: true,
              options: [
                { value_id: '1', value_name: '15寸' },
                { value_id: '2', value_name: '16寸' },
              ],
              additions: { prop_group: { name: '重要属性' } },
            },
            {
              id: '3529',
              label: '负荷指数',
              required: true,
              options: [],
              additions: { prop_group: { name: '重要属性' } },
            },
            {
              id: '4417',
              label: '花纹',
              required: false,
              placeholder: '如 EC300+',
              additions: { prop_group: { name: '其他属性' } },
            },
          ],
        },
      },
    },
  };
  try {
    const rows = attributeRowsFromSchema(schema);
    if (rows.length !== 3) throw Error(`应生成 3 行属性，实际 ${rows.length} 行`);
    const required = rows.filter((row) => row.required).length;
    if (required !== 2) throw Error(`必填项应为 2 行，实际 ${required} 行`);
    return pass('T-ATTR', '类目属性表生成', 'A', `3 行属性（必填 2），下拉与文本分支都走到`);
  } catch (error) {
    return fail('T-ATTR', '类目属性表生成', 'A', (error as Error).message);
  }
}

async function checkStore(workspace: string): Promise<SandboxCheck> {
  const directory = path.join(workspace, 'store');
  const shop = {
    id: 'sandbox-shop',
    name: '隔离测试店铺',
    platform: 'douyin',
    account: '13800000000',
  } as unknown as Shop;
  try {
    const first = await Store.open(directory);
    first.saveShop(shop, '');
    first.close();

    const reopened = await Store.open(directory);
    try {
      const found = reopened.all<Shop>('shops').some((item) => item.id === shop.id);
      if (!found) throw Error('重新打开后读不到刚写入的店铺');

      // 单写入者锁：第一个实例还开着时，第二个必须被挡下，否则会互相覆盖整个库。
      let locked = false;
      try {
        const second = await Store.open(directory);
        second.close();
      } catch {
        locked = true;
      }
      if (!locked) throw Error('同一目录居然能被第二个实例同时打开，单写入者锁失效');
    } finally {
      reopened.close();
    }
    return pass('T-STORE', '资料库读写与单写入者锁', 'S', '写入后重开可读；第二个实例被锁拒绝');
  } catch (error) {
    return fail('T-STORE', '资料库读写与单写入者锁', 'S', (error as Error).message);
  }
}

async function checkBridgeGate(): Promise<SandboxCheck> {
  const bridge = new BrowserBridge('https://fxg.jinritemai.com/');
  try {
    setBridgeGate(() => {
      throw Error('执行已暂停，可继续原任务');
    });
    // 闸门在发请求之前就抛，所以这条用例不会真的连到 127.0.0.1:10086。
    await bridge.call('list_tabs', {}, 3000);
    return fail('T-GATE', '停止/超时后拒绝新命令', 'S', '闸门没拦住，命令竟然发出去了');
  } catch (error) {
    const message = (error as Error).message || String(error);
    if (!message.includes('暂停')) return fail('T-GATE', '停止/超时后拒绝新命令', 'S', `闸门错误不符合预期：${message}`);
    return pass('T-GATE', '停止/超时后拒绝新命令', 'S', '闸门在发请求前拦住，错误文案可读');
  } finally {
    setBridgeGate(null);
  }
}

function checkImageRules(): SandboxCheck {
  const cases: [string, string, string][] = [
    ['https://p3-aio.ecombdimg.com/obj/ecom-shop-material/jpeg_m_1.jpg', 'image/jpeg', 'jpg'],
    ['//p9-aio.ecombdimg.com/obj/ecom-shop-material/abc.png', 'image/png', 'png'],
  ];
  try {
    for (const [raw, contentType, expected] of cases) {
      const url = imageUrlOf(raw);
      if (!url.startsWith('https://')) throw Error(`图片地址没有补全协议：${url}`);
      const ext = imageExtension(url, contentType);
      const ok = expected === 'jpg' ? ['jpg', 'jpeg'].includes(ext) : ext === expected;
      if (!ok) throw Error(`后缀推断错误：${url} -> ${ext}`);
    }
    return pass('T-IMG', '图片地址与后缀规则', 'B', '协议补全与后缀推断符合预期（不下载任何图片）');
  } catch (error) {
    return fail('T-IMG', '图片地址与后缀规则', 'B', (error as Error).message);
  }
}

/** 需要登录态才能做的部分，隔离测试只如实标注，不假装通过。 */
function browserChecks(): SandboxCheck[] {
  return [
    skip('E-READ', '真店只读校验（列表接口、店铺编号）', 'A', '需要登录态：请在「采集」页确认服务正常，再单独跑一次真店只读校验'),
    skip('E-DRAFT', '真店建草稿 -> 读回 -> 删除', 'A', '需要登录态与真实类目：按测试计划 E-01 执行，隔离测试不代跑'),
    skip('D-01', '串店防护（切店前核对）', 'S', '需要两个真实店铺才能构造，隔离测试无法伪造该状态'),
  ];
}

export async function runSandboxTests(options: { appRoot: string; userDataPath: string }): Promise<SandboxReport> {
  const startedAt = new Date().toISOString();
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-sandbox-'));
  const templates = path.join(options.appRoot, 'resources', 'templates');
  const checks: SandboxCheck[] = [];
  try {
    checks.push(await checkEnvironment(options.userDataPath));
    checks.push(...(await checkTemplates(templates)));
    checks.push(await checkRoundTrip(templates, workspace));
    checks.push(checkAttributeSheet());
    checks.push(await checkStore(workspace));
    checks.push(await checkBridgeGate());
    checks.push(checkImageRules());
    checks.push(...browserChecks());
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
  const verdict: SandboxStatus = checks.some((check) => check.status === 'fail')
    ? 'fail'
    : checks.some((check) => check.status === 'pass')
      ? 'pass'
      : 'skip';
  return { startedAt, finishedAt: new Date().toISOString(), verdict, checks };
}

/** 把报告转成可直接粘贴进缺陷单的纯文本。 */
export function sandboxReportText(report: SandboxReport): string {
  const mark = { pass: '通过', fail: '失败', skip: '跳过' } as const;
  const lines = [
    `隔离测试：${{ pass: '通过', fail: '有失败项', skip: '全部跳过' }[report.verdict]}`,
    `开始 ${report.startedAt} / 结束 ${report.finishedAt}`,
    '',
    ...report.checks.map(
      (check) =>
        `[${check.status === 'pass' ? '✓' : check.status === 'fail' ? '✗' : '-'}] ${check.id} ${check.title}（${check.level}｜${mark[check.status]}）${check.detail ? `\n    ${check.detail}` : ''}`,
    ),
  ];
  return lines.join('\n');
}
