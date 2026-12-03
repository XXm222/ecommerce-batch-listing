import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export type EnvStatus = 'ok' | 'warn' | 'fail';

export type EnvItem = {
  key: string;
  label: string;
  status: EnvStatus;
  detail: string;
  hint?: string;
};

export type EnvReport = {
  items: EnvItem[];
  verdict: EnvStatus;
  createdAt: string;
};

/** 采集到的原始事实；把「读环境」和「判环境」分开，判定部分才能单测。 */
export type EnvFacts = {
  platform: string;
  arch: string;
  is64: boolean;
  windowsBuild?: number;
  windowsRelease?: string;
  dpiScale?: number;
  screenWidth?: number;
  screenHeight?: number;
  userDataPath: string;
  userDataWritable: boolean;
  diskFreeMb: number;
  longPathsEnabled?: boolean;
  chrome?: { path: string; major: number } | null;
  bridge?: { reachable: boolean; latencyMs?: number };
  locale: string;
};

const STATUS_ORDER: Record<EnvStatus, number> = { ok: 0, warn: 1, fail: 2 };

function item(
  key: string,
  label: string,
  status: EnvStatus,
  detail: string,
  hint?: string,
): EnvItem {
  return { key, label, status, detail, hint };
}

/**
 * 把环境事实判成「能用 / 能用但要注意 / 用不了」。
 *
 * 判定口径（每条都对应真实踩过的坑）：
 * - Windows 32 位进程跑不了这套依赖（Electron 只有 x64/arm64 包）；
 * - Windows 10 1809（build 17763）以下 Electron 44 起不来；
 * - 屏幕缩放 > 175% 时页面坐标与截图会偏，商品表单点击容易点空；
 * - 数据目录不可写 = 任务库保存必失败；
 * - 磁盘不足 500MB 时导出 Excel + 图片会写一半；
 * - 找不到 Chrome/Edge = 浏览器扩展没地方装，桥接用不了；
 * - 10086 不通 = 采集和上架都会报「浏览器未连接」。
 */
export function evaluateEnvironment(f: EnvFacts): EnvReport {
  const items: EnvItem[] = [];

  const platformOk = f.platform === 'win32' || f.platform === 'darwin';
  items.push(
    platformOk
      ? item('platform', '操作系统', 'ok', `${f.platform} / ${f.arch}`)
      : item('platform', '操作系统', 'fail', `不支持 ${f.platform}`, '只在 Windows 与 macOS 上验证过。'),
  );

  if (f.platform === 'win32' && f.arch !== 'x64') {
    items.push(
      item(
        'arch',
        '处理器架构',
        f.arch === 'arm64' ? 'warn' : 'fail',
        f.arch,
        f.arch === 'arm64'
          ? 'Windows ARM 上走 x64 模拟，能用但没做过长时间压测。'
          : '这套安装包只有 x64 版本。',
      ),
    );
  }
  if (!f.is64) items.push(item('bits', '64 位进程', 'fail', '当前是 32 位', '请装 x64 安装包。'));

  if (f.platform === 'win32') {
    const build = f.windowsBuild || 0;
    const status: EnvStatus = build >= 19045 ? 'ok' : build >= 17763 ? 'warn' : 'fail';
    items.push(
      item(
        'windows',
        'Windows 版本',
        status,
        `${f.windowsRelease || '未知'}（build ${build || '未知'}）`,
        status === 'ok'
          ? undefined
          : status === 'warn'
            ? '低于 Windows 10 22H2，能用但没在旧版本上回归过。'
            : '过于陈旧，Electron 44 无法启动。',
      ),
    );
  }

  const scale = f.dpiScale ?? 1;
  items.push(
    scale <= 1.5
      ? item('dpi', '屏幕缩放', 'ok', `${Math.round(scale * 100)}%`)
      : scale <= 1.75
        ? item('dpi', '屏幕缩放', 'warn', `${Math.round(scale * 100)}%`, '建议 100%~150%，页面按钮可能点偏。')
        : item(
            'dpi',
            '屏幕缩放',
            'warn',
            `${Math.round(scale * 100)}%`,
            '缩放过高时页面坐标会偏，建议改回 100%~150% 再跑批量任务。',
          ),
  );

  if (f.screenWidth && f.screenHeight) {
    const small = f.screenWidth < 1280 || f.screenHeight < 720;
    items.push(
      item(
        'screen',
        '屏幕分辨率',
        small ? 'warn' : 'ok',
        `${f.screenWidth}×${f.screenHeight}`,
        small ? '低于 1280×720 时商品表单会被裁，自动填写可能找不到控件。' : undefined,
      ),
    );
  }

  items.push(
    f.userDataWritable
      ? item('userdata', '数据目录可写', 'ok', f.userDataPath)
      : item(
          'userdata',
          '数据目录可写',
          'fail',
          f.userDataPath,
          '目录不可写：多半是安全软件拦截或权限不足，任务库无法保存。',
        ),
  );

  const free = f.diskFreeMb || 0;
  items.push(
    free >= 2048
      ? item('disk', '剩余磁盘', 'ok', `${Math.round(free / 1024)} GB`)
      : free >= 500
        ? item('disk', '剩余磁盘', 'warn', `${free} MB`, '导出整店图片时可能不够用。')
        : item(
            'disk',
            '剩余磁盘',
            'fail',
            `${free} MB`,
            '低于 500MB，导出会写一半就失败，请先清理磁盘。',
          ),
  );

  if (f.platform === 'win32' && f.longPathsEnabled === false) {
    items.push(
      item(
        'longpath',
        '长路径支持',
        'warn',
        '未开启',
        '导出目录层级深时可能报「路径过长」，建议开启 LongPathsEnabled 或导出到较短路径。',
      ),
    );
  }

  items.push(
    f.chrome
      ? item('browser', '浏览器', 'ok', `${f.chrome.path}（主版本 ${f.chrome.major}）`)
      : item(
          'browser',
          '浏览器',
          'warn',
          '没找到 Chrome / Edge',
          '浏览器扩展需要装在 Chrome 或 Edge 上；也可以先打开浏览器再重新检测。',
        ),
  );

  const bridge = f.bridge;
  items.push(
    bridge?.reachable
      ? item('bridge', '本机连接服务', 'ok', `127.0.0.1:10086 可达（${bridge.latencyMs ?? 0}ms）`)
      : item(
          'bridge',
          '本机连接服务',
          'fail',
          '127.0.0.1:10086 不通',
          '端口被占用或被安全软件拦截时会出现；先重启软件，仍失败再查 10086 端口占用。',
        ),
  );

  const verdict = items.reduce<EnvStatus>(
    (worst, one) => (STATUS_ORDER[one.status] > STATUS_ORDER[worst] ? one.status : worst),
    'ok',
  );
  return { items, verdict, createdAt: new Date().toISOString() };
}

function windowsBuild(): { build?: number; release?: string } {
  if (process.platform !== 'win32') return {};
  const map: Record<string, string> = {
    '10.0.26100': 'Windows 11 24H2',
    '10.0.22631': 'Windows 11 23H2',
    '10.0.22621': 'Windows 11 22H2',
    '10.0.22000': 'Windows 11 21H2',
    '10.0.19045': 'Windows 10 22H2',
    '10.0.19044': 'Windows 10 21H2',
    '10.0.19043': 'Windows 10 21H1',
    '10.0.19042': 'Windows 10 20H2',
    '10.0.17763': 'Windows 10 1809',
  };
  const release = String(os.release());
  return { build: Number(release.split('.')[2] || 0) || undefined, release: map[release] || release };
}

function findChromium(): { path: string; major: number } | null {
  const home = os.homedir();
  const candidates = [
    path.join(process.env['LOCALAPPDATA'] || '', 'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env['PROGRAMFILES'] || 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  ];
  for (const candidate of candidates) {
    try {
      if (!candidate || !fs.existsSync(candidate)) continue;
      const dir = path.dirname(candidate);
      let major = 0;
      try {
        for (const entry of fs.readdirSync(dir)) {
          const m = /^(\d+)\.\d+\.\d+\.\d+$/.exec(entry);
          if (m) major = Math.max(major, Number(m[1]));
        }
      } catch {
        /* 版本目录读不到就只报路径 */
      }
      return { path: candidate, major };
    } catch {
      /* 单个候选失败继续看下一个 */
    }
  }
  return null;
}

async function probeBridge(port = 10086, timeoutMs = 900): Promise<{ reachable: boolean; latencyMs?: number }> {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    await fetch(`http://127.0.0.1:${port}/`, { signal: controller.signal }).catch(() => undefined);
    clearTimeout(timer);
    return { reachable: true, latencyMs: Date.now() - started };
  } catch {
    return { reachable: false };
  }
}

function longPathsEnabled(): boolean | undefined {
  if (process.platform !== 'win32') return undefined;
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled'],
      { encoding: 'utf8', windowsHide: true, timeout: 3000 },
    );
    return /LongPathsEnabled\s+REG_DWORD\s+0x1/i.test(out);
  } catch {
    return undefined;
  }
}

function diskFreeMb(target: string): number {
  try {
    const stat = fs.statfsSync(target);
    return Math.round((Number(stat.bavail) * Number(stat.bsize)) / (1024 * 1024));
  } catch {
    return 0;
  }
}

export async function collectEnvironment(
  userDataPath: string,
  screenInfo?: { scaleFactor?: number; width?: number; height?: number },
): Promise<EnvReport> {
  let writable = false;
  try {
    fs.mkdirSync(userDataPath, { recursive: true });
    const probe = path.join(userDataPath, `.env-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    writable = true;
  } catch {
    writable = false;
  }

  const win = windowsBuild();
  const facts: EnvFacts = {
    platform: process.platform,
    arch: process.arch,
    is64: process.arch === 'x64' || process.arch === 'arm64',
    windowsBuild: win.build,
    windowsRelease: win.release,
    dpiScale: screenInfo?.scaleFactor,
    screenWidth: screenInfo?.width,
    screenHeight: screenInfo?.height,
    userDataPath,
    userDataWritable: writable,
    diskFreeMb: diskFreeMb(userDataPath),
    longPathsEnabled: longPathsEnabled(),
    chrome: findChromium(),
    bridge: await probeBridge(),
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
  };
  return evaluateEnvironment(facts);
}


/**
 * 是否该在启动时自动跑一遍自检。
 *
 * 只在「首次安装」和「版本变化」时跑：每次启动都弹窗会烦人，
 * 但换了机器/换了版本却不检查，环境问题会拖到任务失败才暴露。
 */
export function shouldAutoCheck(storedVersion: string, currentVersion: string): boolean {
  const stored = String(storedVersion || '').trim();
  const current = String(currentVersion || '').trim();
  if (!current) return false;
  return stored !== current;
}
