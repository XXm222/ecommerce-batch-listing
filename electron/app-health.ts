import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EnvCheckItem } from '../src/types';

/**
 * 程序自身是否完好。
 *
 * 环境自检回答的是「这台电脑够不够用」，这里回答的是「这套软件本身有没有坏」：
 * 界面文件在不在、内置模板在不在、示例能不能真被解析、连接服务与扩展的
 * 安装包有没有被安全软件改过、平台适配器有没有全注册上、数据文件能不能打开。
 *
 * 为什么要查这些：用户遇到「点了没反应」时，很难区分是环境问题还是文件损坏；
 * 这两类混在一起排查会绕很久。
 */
export type AppHealthFacts = {
  version: string;
  electron: string;
  packaged: boolean;
  assetsPresent: boolean;
  templates: Array<{ name: string; bytes: number }>;
  sample: { products: number; skus: number; title: string } | null;
  sampleError: string;
  shipped: Array<{ path: string; ok: boolean; detail: string }>;
  enabledPlatforms: string[];
  storeReady: boolean;
};

/** 内置模板的最小体积：小于这个值基本就是 0 字节或被截断。 */
export const TEMPLATE_MIN_BYTES = 3000;

export function evaluateAppHealth(facts: AppHealthFacts): EnvCheckItem[] {
  const items: EnvCheckItem[] = [];

  items.push({
    key: 'app.version',
    label: '软件本体',
    status: facts.packaged ? 'ok' : 'warn',
    detail: `v${facts.version}（Electron ${facts.electron || '未知'}，${facts.packaged ? '安装版' : '开发目录运行'}）`,
    hint: facts.packaged
      ? undefined
      : '当前是从源码目录直接运行的，给别人用请安装 release 里的安装包。',
  });

  items.push({
    key: 'app.assets',
    label: '界面文件',
    status: facts.assetsPresent ? 'ok' : 'fail',
    detail: facts.assetsPresent ? 'dist 界面文件齐全' : '找不到 dist 界面文件',
    hint: facts.assetsPresent ? undefined : '安装包可能不完整，请重新安装。',
  });

  const missing = facts.templates.filter((one) => one.bytes < TEMPLATE_MIN_BYTES);
  const counts = facts.templates
    .map((one) => `${one.name} ${(one.bytes / 1024).toFixed(1)}KB`)
    .join('、');
  items.push({
    key: 'app.templates',
    label: '内置模板',
    status: missing.length === 0 && facts.templates.length >= 4 ? 'ok' : 'fail',
    detail:
      facts.templates.length === 0
        ? '一个模板都没找到'
        : `${facts.templates.length} 个：${counts}`,
    hint:
      missing.length === 0 && facts.templates.length >= 4
        ? undefined
        : `模板缺失或被截断（${missing.map((one) => one.name).join('、') || '数量不足 4 个'}），请重新安装。`,
  });

  items.push({
    key: 'app.importer',
    label: '模板能被解析',
    status: facts.sample ? 'ok' : 'fail',
    detail: facts.sample
      ? `示例解析出 ${facts.sample.products} 个商品 / ${facts.sample.skus} 个 SKU（${facts.sample.title}）`
      : `示例解析失败：${facts.sampleError || '未知原因'}`,
    hint: facts.sample ? undefined : '解析器或模板坏了，导入会直接失败，请重新安装。',
  });

  const bad = facts.shipped.filter((one) => !one.ok);
  items.push({
    key: 'app.shipped',
    label: '连接服务与扩展文件',
    status: bad.length === 0 ? 'ok' : 'fail',
    detail:
      bad.length === 0
        ? `${facts.shipped.length} 个文件校验通过（大小与 sha256 一致）`
        : bad.map((one) => one.detail).join('；'),
    hint:
      bad.length === 0
        ? undefined
        : '这些文件被修改或被安全软件替换过，采集一定连不上，请重新安装并把安装目录加入白名单。',
  });

  items.push({
    key: 'app.platforms',
    label: '平台适配',
    status: facts.enabledPlatforms.length >= 2 ? 'ok' : 'warn',
    detail: facts.enabledPlatforms.length ? facts.enabledPlatforms.join('、') : '没有可用平台',
    hint:
      facts.enabledPlatforms.length >= 2
        ? undefined
        : '可用平台少于两个，检查安装是否完整。',
  });

  items.push({
    key: 'app.store',
    label: '数据文件',
    status: facts.storeReady ? 'ok' : 'fail',
    detail: facts.storeReady ? '业务数据已加载并且可写' : '业务数据没有打开',
    hint: facts.storeReady ? undefined : '数据文件被占用或损坏，关掉其它实例后重开。',
  });

  return items;
}

type ShippedFile = { path: string; bytes?: number; sha256?: string };

/**
 * 校验随包发布的连接服务与浏览器扩展是否与 source.json 里钉住的一致。
 *
 * 这一步的意义是防「文件被替换」：用户把 exe 挪到别的机器、被安全软件
 * 替换成自己的版本、或者安装包没解压完整，都表现为「扩展连不上」。
 */
export function verifyShippedFiles(
  root: string,
  files: ShippedFile[],
): Array<{ path: string; ok: boolean; detail: string }> {
  return files.map((one) => {
    const target = path.join(root, one.path);
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(target);
    } catch {
      return { path: one.path, ok: false, detail: `${one.path} 不存在` };
    }
    if (typeof one.bytes === 'number' && buffer.length !== one.bytes)
      return {
        path: one.path,
        ok: false,
        detail: `${one.path} 大小不符（${buffer.length} ≠ ${one.bytes}）`,
      };
    if (typeof one.sha256 === 'string' && one.sha256) {
      const digest = createHash('sha256').update(buffer).digest('hex');
      if (digest !== one.sha256)
        return { path: one.path, ok: false, detail: `${one.path} 的 sha256 不匹配` };
    }
    return { path: one.path, ok: true, detail: `${one.path} 校验通过` };
  });
}

export type AppHealthContext = {
  resourceRoot: string;
  version: string;
  electron: string;
  packaged: boolean;
  appPath: string;
  userDataPath: string;
  storeReady: boolean;
  enabledPlatforms: string[];
  /** 传进来是为了不把 importer 静态绑进健康检查模块（单测更好跑）。 */
  parseWorkbook?: (file: string, assetsDir?: string) => Promise<Array<{ title: string; skus: unknown[] }>>;
};

export async function collectAppHealth(ctx: AppHealthContext): Promise<EnvCheckItem[]> {
  const distIndex = path.join(ctx.appPath, 'dist', 'index.html');
  const templateDir = path.join(ctx.resourceRoot, 'templates');
  const names = [
    '抖店商品资料模板.xlsx',
    '抖店商品资料示例.xlsx',
    '商品资料模板.xlsx',
    '淘宝商品资料模板.xlsx',
  ];
  const templates = names.map((name) => {
    try {
      return { name, bytes: fs.statSync(path.join(templateDir, name)).size };
    } catch {
      return { name, bytes: 0 };
    }
  });

  let sample: AppHealthFacts['sample'] = null;
  let sampleError = '';
  const samplePath = path.join(templateDir, '抖店商品资料示例.xlsx');
  if (!ctx.parseWorkbook) sampleError = '解析器未提供';
  else {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-health-'));
    try {
      const products = await ctx.parseWorkbook(samplePath, scratch);
      sample = {
        products: products.length,
        skus: products.reduce((sum, one) => sum + one.skus.length, 0),
        title: products[0]?.title ?? '',
      };
    } catch (problem) {
      sampleError = problem instanceof Error ? problem.message : String(problem);
    } finally {
      try {
        fs.rmSync(scratch, { recursive: true, force: true });
      } catch {}
    }
  }

  let shipped: AppHealthFacts['shipped'] = [];
  try {
    const source = JSON.parse(
      fs.readFileSync(path.join(ctx.resourceRoot, 'browser-extension', 'source.json'), 'utf8'),
    ) as { files?: ShippedFile[] };
    shipped = verifyShippedFiles(ctx.resourceRoot, Array.isArray(source.files) ? source.files : []);
  } catch (problem) {
    shipped = [
      {
        path: 'browser-extension/source.json',
        ok: false,
        detail: `校验清单读不出来：${problem instanceof Error ? problem.message : String(problem)}`,
      },
    ];
  }

  return evaluateAppHealth({
    version: ctx.version,
    electron: ctx.electron,
    packaged: ctx.packaged,
    assetsPresent: fs.existsSync(distIndex),
    templates,
    sample,
    sampleError,
    shipped,
    enabledPlatforms: ctx.enabledPlatforms,
    storeReady: ctx.storeReady,
  });
}
