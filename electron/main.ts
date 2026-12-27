import { recordError, writeDiagnostic } from './error-diagnostics';

/** 项目仓库地址：关于页展示用，桌面端不能直接打开外链，走 IPC 交给 shell。 */
const REPOSITORY_URL = 'https://github.com/XXm222/ecommerce-batch-listing';

import { collectEnvironment, shouldAutoCheck } from './env-check';
import { collectAppHealth } from './app-health';
import { runSandboxTests, sandboxReportText } from './sandbox-test';
import { runIdentityGuardCheck, runLiveReadCheck } from './sandbox-live';
import { runDraftLifecycleCheck } from './sandbox-draft';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  screen,
  shell,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { Store } from './store';
import type { ImportFailure } from './importer';
import {
  clampMaxConcurrentShops,
  DEFAULT_MAX_CONCURRENT_SHOPS,
  prepareTasks,
  TaskRunner,
} from './task-runner';
import { parseWorkbook, saveImage } from './importer';
import { pickShop } from './shop-pick';
import { PlatformRegistry } from './platforms/registry';
import { loadDouyinProfile, previewDouyinCategoryMapping } from './platforms/douyin-profile';
import { ShopLoginError } from './platforms/shop-login';
import { ExecutionError } from './execution';
import { BrowserBridge } from './browser-bridge';
import { DouyinCategoryService } from './douyin-category-service';
import {
  DEFAULT_PLATFORM,
  normalizePlatform,
  platformMeta,
  PLATFORM_IDS,
  requireEnabledPlatform,
} from '../src/platforms';
import { sanitizeProducts, saveCollectedProduct } from './product-service';
import { ShopService } from './shop-service';
import { AgentService } from './agent-service';
import { CategoryAttributeAgent, CategoryRecipeStore } from './category-attribute-agent';
import { AiImageConfigService } from './ai-image-config';
import { AiImageService } from './ai-image-service';
import { probeProviderModels, testProviderConnection } from './ai-image-providers';
import { ModelClient } from './model-client';
import { BridgeSetup, ensureBrowserReady, stageBridgeRuntime } from './bridge-setup';
import {
  BITBROWSER_DEFAULT_URL,
  BitBrowserClient,
  getDefaultBitBrowserApiUrl,
  normalizeBitBrowserApiUrl,
  setDefaultBitBrowserApiUrl,
} from './bitbrowser-client';
import { exportBrowserExtension } from './browser-installation';
import {
  exportCategoryAdaptedTemplate,
  exportProductFiles,
  productWorkbookTemplate,
} from './workbook-export';
import { CategoryAdaptationStore } from './category-adaptation';
import { mapCategoryAttributesWithAgent } from './category-agent-mapper';
import { CopilotService } from './copilot-service';
import {
  buildSanitizedDiagnosticBundle,
  DIAGNOSTIC_UPLOAD_SETTING_ID,
  uploadDiagnosticBundle,
  validateDiagnosticUploadUrl,
} from './diagnostic-bundle';
import { ShopCollector } from './shop-collector';
import { TaobaoCollector } from './platforms/taobao-collector';
import { DouyinCollector } from './douyin-collector';
import { attributeSheetWorkbook } from './douyin-attribute-sheet';
import { fetchCategoryAttributes } from './douyin-attribute-service';
import { DouyinApiDraft } from './platforms/douyin-api-draft';
import { AppUpdater } from './app-updater';
import { LocalMcpServer, LISTING_SOP_TEXT } from './mcp-server';
import { prepareAutomaticInstall, acknowledgeAutomaticInstall } from './auto-install';
import { isTaobaoProduct } from '../src/domain';
import type {
  AgentConfigInput,
  AiImageCommitRequest,
  AiImageGenerateSlotRequest,
  AiImagePlanRequest,
  Asset,
  CopilotAttachedAsset,
  CopilotChatMessage,
  DiagnosticBundle,
  ImageProviderPresetInput,
  PlatformId,
  Product,
  Shop,
  ShopInput,
  ShopLoginResult,
  Task,
  Workspace,
} from '../src/types';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);
// Keep Electron's existing identity for user data and saved shop credentials.
app.setName('商品运营台');
const apiDraftPreview =
  app.isPackaged &&
  JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'))
    .goodsApiDraftPreview === true;
if (process.env.GOODS_WORKSPACE_DATA_DIR)
  app.setPath('userData', path.resolve(process.env.GOODS_WORKSPACE_DATA_DIR));
else if (apiDraftPreview)
  app.setPath('userData', path.join(app.getPath('appData'), '商品运营台-API试用'));
let window: BrowserWindow | null = null;
let store: Store;
let encryptionAvailable = false;
let importing = false;
let exporting = false;
let installingUpdate = false;
let updater: AppUpdater;
let updateTimer: NodeJS.Timeout | undefined;
let serial = Promise.resolve();
let runner: TaskRunner;
let agent: AgentService;
let mcpServer: LocalMcpServer;
let shopLoginBusy = false;
let lastLoginShopId = '';
let collector: ShopCollector;
let taobaoCollector: TaobaoCollector;
let douyinCollector: DouyinCollector;
/** MCP 专用隔离采集器：独立缓存目录、静默 emit，绝不干扰桌面「店铺商品采集」页面状态。 */
let mcpPddCollector: ShopCollector;
let mcpTaobaoCollector: TaobaoCollector;
let mcpDouyinCollector: DouyinCollector;
/** 当前活动的采集器：按店铺平台在 collection:list 时切换。 */
let activeCollector: ShopCollector | TaobaoCollector | DouyinCollector;
const root = () => app.getAppPath();
const resource = (...segments: string[]) =>
  path.join(
    app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'resources')
      : path.join(root(), 'resources'),
    ...segments,
  );
const assetsDir = () => path.join(app.getPath('userData'), 'assets');
const workspace = (): Workspace => ({
  products: store
    .all<Product>('products')
    .sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || '')),
  shops: store.all<Shop>('shops').sort((a, b) => a.name.localeCompare(b.name)),
  tasks: store.all<Task>('tasks').sort((a, b) => b.time.localeCompare(a.time)),
  version: app.getVersion(),
  encryptionAvailable,
});
const assetId = /^[a-f0-9]{64}$/;
async function measureLocal<T>(name: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now(),
    startedAt = new Date().toISOString();
  let status: 'done' | 'failed' = 'done';
  try {
    return await work();
  } catch (error) {
    status = 'failed';
    throw error;
  } finally {
    writeDiagnostic(path.join(app.getPath('userData'), 'operation-timings.jsonl'), {
      name,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - start),
      status,
    });
  }
}

async function encrypt(password: string) {
  const asyncStorage = safeStorage as typeof safeStorage & {
    isAsyncEncryptionAvailable?: () => Promise<boolean>;
    encryptStringAsync?: (value: string) => Promise<Buffer>;
  };
  if (
    !asyncStorage.encryptStringAsync ||
    !asyncStorage.isAsyncEncryptionAvailable ||
    !(await asyncStorage.isAsyncEncryptionAvailable())
  )
    throw new Error('系统加密服务不可用，无法保存密码');
  return (await asyncStorage.encryptStringAsync(password)).toString('base64');
}
function timedEncryption(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('系统凭据授权尚未完成，请完成系统提示后重试。资料未保存。')),
      45000,
    );
    encrypt(password).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
function workerImport(data: {
  files?: string[];
  folder?: string;
  withImages: boolean;
}): Promise<{ products: Product[]; assets: Asset[]; failures: ImportFailure[] }> {
  return new Promise((resolve, reject) => {
    const workerRoot = app.isPackaged
      ? __dirname.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
      : __dirname;
    const worker = new Worker(path.join(workerRoot, 'import-worker.js'), {
      workerData: { ...data, assetsDir: assetsDir() },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error('资料识别超时，请缩小文件夹后重试'));
    }, 45000);
    worker.once('message', (message) => {
      clearTimeout(timer);
      void worker.terminate();
      message.ok ? resolve(message.data) : reject(new Error(message.error));
    });
    worker.once('error', (error) => {
      clearTimeout(timer);
      reject(new Error('资料识别线程失败，请检查文件后重试', { cause: error }));
    });
    worker.once('exit', (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error('资料识别已中断'));
      }
    });
  });
}
function handler(name: string, fn: (input: any) => any, mutation = false) {
  ipcMain.handle(name, async (event, input) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      return { ok: false, error: '调用来源不正确' };
    const run = async () => {
      try {
        if (installingUpdate) throw Error('正在打开更新安装包，请稍候');
        return { ok: true, data: await fn(input) };
      } catch (error) {
        recordError(
          path.join(app.getPath('userData'), 'operation-timings.jsonl'),
          `IPC:${name}`,
          error,
        );
        return {
          ok: false,
          error: error instanceof Error ? error.message : '操作失败，请重试',
          imageIssues: (error as { imageIssues?: string[] })?.imageIssues,
        };
      }
    };
    if (!mutation) return run();
    return enqueueSerial(run);
  });
}
function enqueueSerial<T>(work: () => Promise<T> | T): Promise<T> {
  const next = serial.then(() => work());
  serial = next.then(
    () => {},
    () => {},
  );
  return next;
}
/** 自动自检只在「每个版本跑一次」，记录放用户数据目录，不污染业务库。 */
function envCheckRecordPath() {
  return path.join(app.getPath('userData'), 'env-check.json');
}
function readEnvCheckVersion(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(envCheckRecordPath(), 'utf8')) as { version?: unknown };
    return typeof raw?.version === 'string' ? raw.version : '';
  } catch {
    return '';
  }
}
function writeEnvCheckVersion(version: string) {
  try {
    fs.writeFileSync(envCheckRecordPath(), JSON.stringify({ version, checkedAt: Date.now() }));
  } catch {}
}
/**
 * 环境 + 程序自身的完整体检。
 *
 * 环境项回答「这台电脑够不够用」，程序项回答「这套软件本身有没有坏」，
 * 两边都合格才算真能用。verdict 取最严重的一项。
 */
async function envReport() {
  const display = screen.getPrimaryDisplay();
  const base = await collectEnvironment(app.getPath('userData'), {
    scaleFactor: display.scaleFactor,
    width: display.size.width,
    height: display.size.height,
  });
  const appItems = await collectAppHealth({
    resourceRoot: resource(),
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
    userDataPath: app.getPath('userData'),
    storeReady: store !== null,
    enabledPlatforms: PLATFORM_IDS.filter((id) => platformMeta(id).enabled),
    parseWorkbook,
  });
  const items = [...appItems, ...base.items];
  const verdict: 'ok' | 'warn' | 'fail' = items.some((one) => one.status === 'fail')
    ? 'fail'
    : items.some((one) => one.status === 'warn')
      ? 'warn'
      : 'ok';
  return { ...base, items, verdict };
}
/**
 * 等渲染进程加载完再发消息。
 *
 * 启动自检在 1.5 秒后就开始跑，机器慢时页面还没加载完，
 * 这时 send 出去的事件会直接丢——用户永远看不到那份报告。
 */
async function waitForRenderer(timeoutMs = 15000): Promise<boolean> {
  const target = window;
  if (!target || target.isDestroyed()) return false;
  if (!target.webContents.isLoading()) return true;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      target.webContents.removeListener('did-finish-load', done);
      resolve(false);
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    target.webContents.once('did-finish-load', done);
  });
}
/**
 * 首次安装或版本变化时跑一次环境自检。
 *
 * 静默失败：自检是护栏，不能反过来把启动搞崩。
 */
async function autoEnvCheck() {
  try {
    const version = app.getVersion();
    if (!shouldAutoCheck(readEnvCheckVersion(), version)) return;
    const report = await envReport();
    // 合格就记版本，静默通过；不合格要保证真的送到界面上再记，
    // 否则「记了版本但没弹窗」会让用户永久错过这次提示。
    if (report.verdict === 'ok') {
      writeEnvCheckVersion(version);
      return;
    }
    if (!(await waitForRenderer())) return;
    window?.webContents.send('env:notice', report);
    writeEnvCheckVersion(version);
  } catch {}
}
async function createWindow() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.max(1200, Math.min(1480, workArea.width - 40));
  const height = Math.max(760, Math.min(960, workArea.height - 40));
  window = new BrowserWindow({
    width,
    height,
    minWidth: 1080,
    minHeight: 700,
    center: true,
    title: apiDraftPreview ? '电商批量上架助手 · API试用版' : '电商批量上架助手',
    icon: resource('icon.png'),
    backgroundColor: '#f5f5f6',
    autoHideMenuBar: true,
    fullscreenable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (apiDraftPreview) window.on('page-title-updated', (event) => event.preventDefault());
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false),
  );
  if (process.env.GOODS_DEV_URL === 'http://127.0.0.1:5178')
    await window.loadURL(process.env.GOODS_DEV_URL);
  else await window.loadFile(path.join(root(), 'dist', 'index.html'));
  window.on('closed', () => {
    window = null;
  });
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app
    .whenReady()
    .then(async () => {
      app.setAboutPanelOptions({ applicationName: '电商批量上架助手' });
      await acknowledgeAutomaticInstall(
        path.join(app.getPath('userData'), 'updates'),
        app.getVersion(),
        app.getPath('exe'),
        false,
      );
      store = await Store.open(app.getPath('userData'));
      const savedBitConfig = store.setting<{ apiUrl?: string }>('bitbrowser');
      if (savedBitConfig?.value?.apiUrl) {
        try {
          setDefaultBitBrowserApiUrl(savedBitConfig.value.apiUrl);
        } catch {
          setDefaultBitBrowserApiUrl(BITBROWSER_DEFAULT_URL);
        }
      }
      // 二进制放到用户数据目录（按内容哈希分目录），App 更新不会碰正在运行的进程。
      const bridgeRoot = await stageBridgeRuntime(resource(), app.getPath('userData')).catch(() =>
        resource(),
      );
      const bridgeSetup = new BridgeSetup(bridgeRoot);
      const requireBrowser = async (platform: unknown = DEFAULT_PLATFORM, shop?: Shop) => {
        if (shop?.browserProfile?.provider === 'bitbrowser') {
          const health = await new BitBrowserClient(shop.browserProfile.apiUrl).check();
          if (!health.available) {
            throw new Error(
              `比特浏览器连接未就绪：${health.message}。请先启动本机比特浏览器客户端后重试`,
            );
          }
          return;
        }
        const meta = requireEnabledPlatform(platform);
        const status = await ensureBrowserReady(bridgeSetup, () => shell.openExternal(meta.portal));
        if (status.state !== 'ready')
          throw new Error(
            `浏览器连接未就绪：${status.message}。请打开“浏览器连接”查看安装教程并重新检测`,
          );
      };
      const shopForTasks = (ids: unknown): Shop | undefined => {
        const task = store
          .all<Task>('tasks')
          .find((t) => Array.isArray(ids) && t.id === (ids as string[])[0]);
        return task ? store.all<Shop>('shops').find((s) => s.id === task.shopId) : undefined;
      };
      const platformForTasks = (ids: unknown) => {
        const task = store
          .all<Task>('tasks')
          .find((t) => Array.isArray(ids) && t.id === (ids as string[])[0]);
        return (
          task?.platform ?? store.all<Shop>('shops').find((s) => s.id === task?.shopId)?.platform
        );
      };
      const decryptShopPassword = async (shop: Shop) => {
        const secret = store.secret(shop.id);
        if (!secret) throw new Error('店铺密码未保存，请到店铺管理补充');
        const decrypted = await safeStorage.decryptStringAsync(Buffer.from(secret, 'base64'));
        if (decrypted.shouldReEncrypt)
          store.saveShop(shop, await timedEncryption(decrypted.result));
        return decrypted.result;
      };
      const decryptSettingSecret = async (secret: string) =>
        (await safeStorage.decryptStringAsync(Buffer.from(secret, 'base64'))).result;
      const categoryAdaptation = new CategoryAdaptationStore(store);
      const getAgentModelClient = async () => {
        const row = store.setting<{ baseUrl?: string; model?: string }>('agent');
        if (!row?.value?.baseUrl || !row?.value?.model || !row.secret) return null;
        const apiKey = await decryptSettingSecret(row.secret);
        return new ModelClient({
          baseUrl: row.value.baseUrl,
          model: row.value.model,
          apiKey,
        });
      };
      const categoryRecipes = new CategoryRecipeStore(app.getPath('userData'));
      const categoryAgent = new CategoryAttributeAgent(categoryRecipes, async () => {
        const row = store.setting<{
          baseUrl?: string;
          model?: string;
          autoAdaptNewCategory?: boolean;
          autoActivateVerified?: boolean;
        }>('agent');
        if (!row?.value?.baseUrl || !row?.value?.model) return null;
        let apiKey = '';
        if (row.secret) {
          try {
            apiKey = await decryptSettingSecret(row.secret);
          } catch {
            return null;
          }
        }
        const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(
          row.value.baseUrl,
        );
        if (!local && !apiKey) return null;
        return {
          enabled: row.value.autoAdaptNewCategory ?? true,
          autoActivateVerified: row.value.autoActivateVerified ?? false,
          model: row.value.model,
          apiKey,
          complete(messages, tools, signal, options) {
            return new ModelClient({
              baseUrl: row.value.baseUrl!,
              model: row.value.model!,
              apiKey,
            }).complete(messages, tools, signal, options);
          },
        };
      });
      const platforms = new PlatformRegistry(
        app.getPath('userData'),
        decryptShopPassword,
        categoryAgent,
      );
      /** 资料上记的店铺 → 店铺记录；解析规则见 pickShop（支持店铺 ID，名称归一化，同名报歧义）。 */
      const productShop = (product: Product): Shop =>
        pickShop(store.all<Shop>('shops'), product.expectedShop);
      const readMaxConcurrentShops = (): number => {
        const saved = store.setting<{ maxConcurrentShops?: number }>('concurrency');
        return clampMaxConcurrentShops(
          saved?.value?.maxConcurrentShops ?? DEFAULT_MAX_CONCURRENT_SHOPS,
        );
      };
      runner = new TaskRunner(
        store,
        app.getPath('userData'),
        (shop) => platforms.adapterFor(shop),
        (error) => {
          recordError(
            path.join(app.getPath('userData'), 'operation-timings.jsonl'),
            '任务状态保存失败',
            error,
          );
          dialog.showErrorBox(
            '执行已停止',
            '本机任务状态无法保存，请保留应用数据并检查磁盘空间或文件权限。已尝试保存的商品须先核对原草稿。',
          );
        },
        undefined,
        readMaxConcurrentShops,
      );
      runner.recover();
      agent = new AgentService(
        store,
        timedEncryption,
        async (secret) =>
          (await safeStorage.decryptStringAsync(Buffer.from(secret, 'base64'))).result,
        () => runner.isActive || shopLoginBusy || collector?.busy,
        (t, s) => platforms.forShop(s).inspectDiagnosis(t, s),
        (t, s, name) => platforms.forShop(s).recoverPage(t, s, name),
      );
      agent.recover();
      const aiImageConfig = new AiImageConfigService(store, timedEncryption, decryptSettingSecret);
      const aiImageService = new AiImageService(store, aiImageConfig, assetsDir, {
        getTextPlanner: () => {
          const row = store.setting<{ baseUrl?: string; model?: string }>('agent');
          if (!row?.value?.baseUrl || !row?.value?.model || !row.secret) return undefined;
          return {
            async complete(messages, tools, signal) {
              const apiKey = await decryptSettingSecret(row.secret);
              const client = new ModelClient({
                baseUrl: row.value.baseUrl!,
                model: row.value.model!,
                apiKey,
              });
              return client.complete(messages, tools, signal);
            },
          };
        },
        getVisionBackend: async () => {
          const row = store.setting<{ baseUrl?: string; model?: string }>('agent');
          if (!row?.value?.baseUrl || !row?.value?.model || !row.secret) return undefined;
          const apiKey = await decryptSettingSecret(row.secret);
          return {
            kind: 'openai_chat',
            baseUrl: row.value.baseUrl,
            model: row.value.model,
            apiKey,
          };
        },
      });
      updater = new AppUpdater(
        app.getVersion(),
        path.join(app.getPath('userData'), 'updates'),
        (state) => {
          if (window && !window.isDestroyed()) window.webContents.send('updates:changed', state);
        },
        undefined,
        undefined,
        undefined,
        undefined,
        fs.readFileSync(resource('updates', 'release-public.pem'), 'utf8'),
        fs.readFileSync(resource('release-notes.txt'), 'utf8').trim(),
      );
      handler('updates:state', () => updater.state);
      handler('updates:check', () => updater.check());
      handler('updates:download', () => updater.download());
      handler('updates:cancel', () => updater.cancel());
      const guardUpdate = () => {
        if (
          runner.isActive ||
          agent.busy ||
          shopLoginBusy ||
          importing ||
          exporting ||
          collector?.busy
        )
          throw Error('请等待商品任务、登录及资料处理结束后再更新');
      };
      handler('updates:install', async () => {
        guardUpdate();
        if (updater.state.status !== 'ready') {
          const state = await updater.download();
          if (state.status !== 'ready') throw Error(state.message || '更新包未下载完成');
        }
        guardUpdate();
        const { file, release } = await updater.automaticInstallation();
        installingUpdate = true;
        try {
          const launch = await prepareAutomaticInstall(
            file,
            release,
            app.getPath('exe'),
            path.join(app.getPath('userData'), 'updates'),
            resource('updates'),
          );
          await launch();
          app.quit();
        } catch (error) {
          installingUpdate = false;
          throw error;
        }
      });
      handler('updates:manual', async () => {
        guardUpdate();
        const file = await updater.installationPath();
        guardUpdate();
        installingUpdate = true;
        try {
          const error = await shell.openPath(file);
          if (error) throw Error('无法打开安装包，请重新下载后重试');
          app.quit();
        } catch (error) {
          installingUpdate = false;
          throw error;
        }
      });
      const prepareExportProduct = (raw: unknown) => {
        const [p] = sanitizeProducts(store, [raw]);
        const original = raw as Product;
        if (isTaobaoProduct(p)) {
          if (typeof original.outerId !== 'string' && original.outerId !== undefined)
            throw Error('商家编码格式不正确');
          p.outerId = original.outerId || '';
          if (p.outerId.length > 2000) throw Error('商家编码过长');
          if (!original.taobao || typeof original.taobao !== 'object')
            throw Error('淘宝发品设置尚未填写');
          p.taobao = { ...original.taobao };
          for (const key of [
            'originProvince',
            'originCity',
            'extractWay',
            'freightBearer',
            'deliveryTime',
            'shelfTime',
            'auctionPoint',
          ] as const)
            if (typeof p.taobao[key] !== 'string' || p.taobao[key].length > 200)
              throw Error('淘宝发品设置格式不正确');
        }
        return p;
      };
      const exportProducts = async (products: Product[]) => {
        if (exporting) throw Error('正在生成 Excel，请稍候');
        exporting = true;
        try {
          const single = products.length === 1;
          const selected = await dialog.showSaveDialog(window!, {
            title: single ? '导出含图片 Excel' : '导出商品资料压缩包',
            defaultPath: path.join(
              app.getPath('documents'),
              single
                ? `${products[0].code.replace(/[\\/:*?"<>|]/g, '-')}-含图片.xlsx`
                : `商品资料-${products.length}件.zip`,
            ),
            filters: single
              ? [{ name: 'Excel 商品资料', extensions: ['xlsx'] }]
              : [{ name: '商品资料压缩包', extensions: ['zip'] }],
          });
          if (selected.canceled || !selected.filePath) return null;
          const shops = store.all<Shop>('shops');
          const bytes = await measureLocal('生成含图片 Excel', () =>
            exportProductFiles(
              products,
              (p) => resource('templates', productWorkbookTemplate(p, shops)),
              assetsDir(),
            ),
          );
          // Construct the complete file before replacing the operator's selected destination.
          const temporary = `${selected.filePath}.${randomUUID()}.tmp`;
          try {
            await fs.promises.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
            await fs.promises.rename(temporary, selected.filePath);
          } finally {
            await fs.promises.rm(temporary, { force: true }).catch(() => {});
          }
          shell.showItemInFolder(selected.filePath);
          return selected.filePath;
        } finally {
          exporting = false;
        }
      };
      handler('products:export', (raw: unknown) => exportProducts([prepareExportProduct(raw)]));
      handler('products:export-selection', (ids: unknown) => {
        if (
          !Array.isArray(ids) ||
          !ids.length ||
          ids.length > 50 ||
          ids.some((id) => typeof id !== 'string') ||
          new Set(ids).size !== ids.length
        )
          throw Error('一次请选择 1 至 50 件资料库商品');
        const library = new Map(store.all<Product>('products').map((p) => [p.id, p]));
        return exportProducts(
          ids.map((id) => {
            const p = library.get(id);
            if (!p) throw Error('所选商品已变化，请重新选择');
            return prepareExportProduct(p);
          }),
        );
      });
      store.onTaskChanged((task) => {
        if (window && !window.isDestroyed()) window.webContents.send('tasks:changed', task);
      });
      const shopService = new ShopService(store, timedEncryption, (id) =>
        store.all<Task>('tasks').some((t) => t.shopId === id && t.status === 'running'),
      );
      // Check provider support here; accessing the Keychain can require user authorization.
      // Only request the actual key while saving credentials, after the window is visible.
      const asyncStorage = safeStorage as typeof safeStorage & {
        encryptStringAsync?: (value: string) => Promise<Buffer>;
      };
      encryptionAvailable =
        ['darwin', 'win32'].includes(process.platform) &&
        typeof asyncStorage.encryptStringAsync === 'function';
      protocol.handle('media', (request) => {
        const url = new URL(request.url);
        const id = url.pathname.slice(1);
        if (
          url.hostname !== 'asset' ||
          !assetId.test(id) ||
          !store.all<Asset>('assets').some((a) => a.id === id)
        )
          return new Response('Not found', { status: 404 });
        return net.fetch(pathToFileURL(path.join(assetsDir(), id)).toString());
      });
      handler('workspace:load', workspace);
      /**
       * 严格只读入口：只将内部店铺 ID 交给抖店 runtime 的固定探针。
       * 不建立 bridge、不登录、不导航、不触发任何 store 写入。
       */
      handler('douyin:probe-visible-brand', async (input: unknown) => {
        const shopId =
          input &&
          typeof input === 'object' &&
          typeof (input as { shopId?: unknown }).shopId === 'string'
            ? (input as { shopId: string }).shopId.trim()
            : '';
        if (!shopId || shopId.length > 128)
          return { status: 'unavailable' as const, reason: '店铺编号无效' };
        const shop = store.all<Shop>('shops').find((current) => current.id === shopId);
        if (!shop || normalizePlatform(shop.platform) !== 'douyin')
          return { status: 'unavailable' as const, reason: '所选店铺不是已保存的抖店店铺' };
        const runtime = platforms.forShop(shop);
        if (!runtime.probeVisibleBrand)
          return { status: 'unavailable' as const, reason: '当前平台没有只读品牌探针' };
        return runtime.probeVisibleBrand(shop);
      });
      /**
       * 纯本地预览：读取当前 userData 的 profile 层级并计算映射，
       * 不触碰 bridge、网络、店铺记录或任务。
       */
      handler('douyin:preview-category-mapping', (input: unknown) => {
        const value = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const shopId = typeof value.shopId === 'string' ? value.shopId.trim() : '';
        const sourcePath = typeof value.sourcePath === 'string' ? value.sourcePath : '';
        if (!shopId || shopId.length > 128)
          return {
            status: 'invalid' as const,
            sources: [],
            errors: ['店铺编号无效'],
            warnings: [],
          };
        if (sourcePath.length > 500)
          return {
            status: 'invalid' as const,
            sources: [],
            errors: ['来源类目过长'],
            warnings: [],
          };
        const shop = store.all<Shop>('shops').find((current) => current.id === shopId);
        if (!shop || normalizePlatform(shop.platform) !== 'douyin')
          return {
            status: 'invalid' as const,
            sources: [],
            errors: ['所选店铺不是已保存的抖店店铺'],
            warnings: [],
          };
        const loaded = loadDouyinProfile(app.getPath('userData'), shop.id);
        return previewDouyinCategoryMapping(
          loaded.profile,
          sourcePath,
          loaded.sources,
          loaded.warnings,
        );
      });
      const douyinCategorySessions = new Map<
        string,
        {
          bound: string;
          bridge: BrowserBridge;
          api: DouyinApiDraft;
          categories: DouyinCategoryService;
        }
      >();
      const douyinCategorySession = async (input: unknown) => {
        if (typeof input !== 'string' || !input.trim()) throw Error('请先选择抖店店铺');
        const shop = store.all<Shop>('shops').find((item) => item.id === input.trim());
        if (!shop || normalizePlatform(shop.platform) !== 'douyin')
          throw Error('找不到所选抖店店铺');
        const bound = DouyinApiDraft.boundShopId(shop);
        let session = douyinCategorySessions.get(shop.id);
        if (session?.bound !== bound) {
          const bridge = new BrowserBridge('https://fxg.jinritemai.com/ffa/g/list');
          const api = new DouyinApiDraft(bridge, app.getPath('userData'), async () => {});
          session = { bound, bridge, api, categories: new DouyinCategoryService(bridge) };
          douyinCategorySessions.set(shop.id, session);
        }
        await session.bridge.connect(shop.browserProfile);
        await session.api.verifyBoundShop(shop);
        return { shop, ...session };
      };
      handler(
        'douyin:attribute-sheet',
        async (input: unknown) => {
          const value =
            input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
          const categoryId = typeof value.categoryId === 'string' ? value.categoryId.trim() : '';
          const categoryPath =
            typeof value.categoryPath === 'string' ? value.categoryPath.trim() : '';
          if (!/^\d+$/.test(categoryId)) throw new Error('请先选择类目');
          const { shop, api } = await douyinCategorySession(value.shopId);
          const rows = await fetchCategoryAttributes(api, shop, categoryId);
          const buffer = await attributeSheetWorkbook(rows, categoryPath || categoryId);
          const safe = (categoryPath || categoryId).replace(/[\\/:*?"<>|>]/g, '_').slice(0, 60);
          const target = path.join(app.getPath('downloads'), `抖店属性_${safe}.xlsx`);
          fs.writeFileSync(target, buffer);
          shell.showItemInFolder(target);
          return {
            path: target,
            count: rows.length,
            required: rows.filter((row) => row.required).length,
          };
        },
        true,
      );
      handler('browser:connection', () => bridgeSetup.start());
      // 更新后旧守护进程常与新扩展版本不一致，这里一键重启（只动本机服务，不碰用户扩展）。
      handler('browser:repair', () => bridgeSetup.repair(), true);
      handler('env:check', () => envReport());
      // 隔离测试：临时目录 + 零网络，只证明「离线部分没坏」。需要登录态的用例会明确标成跳过。
      handler('test:sandbox', () =>
        runSandboxTests({ appRoot: app.getAppPath(), userDataPath: app.getPath('userData') }),
      );
      /**
       * 真店只读校验：只打开抖店商品列表页并 GET 两个只读接口，用来证明「登录态对、店铺对」。
       * 不点按钮、不写数据，也不进任务队列。
       */
      handler(
        'test:sandbox-live',
        (shopId: unknown) => {
          const id = typeof shopId === 'string' ? shopId.trim() : '';
          if (!id || id.length > 128) throw Error('先选一家抖店店铺');
          const shop = store.all<Shop>('shops').find((current) => current.id === id);
          if (!shop || normalizePlatform(shop.platform) !== 'douyin')
            throw Error('真店只读校验目前只接已保存的抖店店铺');
          return runLiveReadCheck({
            douyinShopId: shop.douyinShopId,
            browserProfile: shop.browserProfile,
          });
        },
        true,
      );
      /** 串店防护反向验证：只读同一份数据，拿假编号证明「不一致会被拦」。 */
      handler(
        'test:sandbox-identity',
        (shopId: unknown) => {
          const id = typeof shopId === 'string' ? shopId.trim() : '';
          if (!id || id.length > 128) throw Error('先选一家抖店店铺');
          const shop = store.all<Shop>('shops').find((current) => current.id === id);
          if (!shop || normalizePlatform(shop.platform) !== 'douyin')
            throw Error('串店反向验证目前只接已保存的抖店店铺');
          return runIdentityGuardCheck({
            douyinShopId: shop.douyinShopId,
            browserProfile: shop.browserProfile,
          });
        },
        true,
      );
      /** 真店建草稿 → 读回 → 删除：会写后台，必须由用户在页面上确认后再触发。 */
      let lastDraftCheckAt = 0;
      handler(
        'test:sandbox-draft',
        (shopId: unknown) => {
          const id = typeof shopId === 'string' ? shopId.trim() : '';
          if (!id || id.length > 128) throw Error('先选一家抖店店铺');
          const shop = store.all<Shop>('shops').find((current) => current.id === id);
          if (!shop || normalizePlatform(shop.platform) !== 'douyin')
            throw Error('建草稿校验目前只接已保存的抖店店铺');
          DouyinApiDraft.boundShopId(shop);
          // 这一步会在后台真建草稿：即使 UI 被连点或被脚本误调，也别一次产生好几条。
          const now = Date.now();
          if (now - lastDraftCheckAt < 30_000)
            throw Error('建草稿校验 30 秒内只能跑一次，避免误触产生多条草稿');
          lastDraftCheckAt = now;
          return runDraftLifecycleCheck({ shop, directory: app.getPath('userData') });
        },
        true,
      );
      handler('test:sandbox-report', (report: unknown) =>
        typeof report === 'object' && report ? sandboxReportText(report as never) : '',
      );
      handler('app:open-repository', () => shell.openExternal(REPOSITORY_URL), true);
      handler('categories:query', async (input: unknown) => {
        const value = (input || {}) as { kind?: unknown; id?: unknown; shopId?: unknown };
        const kind = String(value.kind || '');
        if (!['roots', 'children', 'detail'].includes(kind)) throw Error('类目请求参数不正确');
        const { categories } = await douyinCategorySession(value.shopId);
        if (kind === 'roots') return categories.roots();
        if (kind === 'children') return categories.children(Number(value.id || 0));
        return categories.detail(Number(value.id || 0));
      });
      handler(
        'browser:export-extension',
        async () => {
          const result = await exportBrowserExtension(resource(), app.getPath('documents'));
          shell.showItemInFolder(result.folder);
          return result;
        },
        true,
      );
      handler(
        'browser:copy-extension-path',
        async () => {
          const result = await exportBrowserExtension(resource(), app.getPath('documents'));
          clipboard.writeText(result.folder);
          return result;
        },
        true,
      );
      handler('browser:guide', async () => {
        const error = await shell.openPath(resource('browser-extension', '安装指南.html'));
        if (error) throw new Error('教程未能打开，请查看 App 内的安装步骤');
      });
      handler('browser:help', () =>
        shell.openExternal('https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-introduction'),
      );
      handler('browser:copy-address', async () => {
        const status = await bridgeSetup.check();
        clipboard.writeText(status.wsAddress);
      });
      handler('browser:copy-extension-page', (browser: string) => {
        if (!['chrome', 'edge'].includes(browser)) throw new Error('请选择 Chrome 或 Edge');
        clipboard.writeText(`${browser}://extensions/`);
      });
      handler('products:import', async (kind: string) => {
        if (importing) throw new Error('正在读取资料，请稍候');
        if (!['excel', 'folder', 'example'].includes(kind)) throw new Error('导入类型不正确');
        importing = true;
        try {
          let data: { files?: string[]; folder?: string; withImages: boolean };
          if (kind === 'example')
            data = {
              files: [
                resource('templates', '泡脚桶示例.xlsx'),
                resource('assets', 'foot-bath-main.png'),
                resource('assets', 'foot-bath-scene.png'),
              ],
              withImages: true,
            };
          else {
            const result = await dialog.showOpenDialog(window!, {
              title: kind === 'excel' ? '选择商品 Excel' : '选择商品资料文件夹',
              properties: kind === 'excel' ? ['openFile', 'multiSelections'] : ['openDirectory'],
              filters:
                kind === 'excel' ? [{ name: 'Excel 商品资料', extensions: ['xlsx'] }] : undefined,
            });
            if (result.canceled) return null;
            data =
              kind === 'excel'
                ? { files: result.filePaths, withImages: false }
                : { folder: result.filePaths[0], withImages: true };
          }
          const result = await measureLocal('Excel识别及图片提取', async () => {
            const r = await workerImport(data);
            store.saveAssets(r.assets);
            return r;
          });
          if (kind === 'example')
            for (const p of result.products)
              if (workspace().products.some((existing) => existing.code === p.code))
                p.code = `DEMO-FB-${Date.now().toString().slice(-8)}`;
          return { products: result.products, failures: result.failures };
        } finally {
          importing = false;
        }
      });
      handler('products:import-paths', async (rawPaths: unknown) => {
        if (importing) throw new Error('正在读取资料，请稍候');
        const list = Array.isArray(rawPaths)
          ? rawPaths.filter(
              (item): item is string => typeof item === 'string' && item.trim() !== '',
            )
          : [];
        if (!list.length) return null;
        if (list.length > 200) throw new Error('一次最多拖入 200 个文件');
        importing = true;
        try {
          let data: { files?: string[]; folder?: string; withImages: boolean };
          const firstStat = fs.existsSync(list[0]) ? fs.statSync(list[0]) : null;
          if (list.length === 1 && firstStat?.isDirectory()) {
            data = { folder: list[0], withImages: true };
          } else {
            const xlsxFiles = list.filter(
              (p) =>
                p.toLowerCase().endsWith('.xlsx') && fs.existsSync(p) && fs.statSync(p).isFile(),
            );
            if (!xlsxFiles.length) throw new Error('请拖入 .xlsx 商品表格或商品资料文件夹');
            data = { files: xlsxFiles, withImages: false };
          }
          const result = await measureLocal('拖拽识别及图片提取', async () => {
            const r = await workerImport(data);
            store.saveAssets(r.assets);
            return r;
          });
          return { products: result.products, failures: result.failures };
        } finally {
          importing = false;
        }
      });
      handler('products:supplement', async () => {
        const selected = await dialog.showOpenDialog(window!, {
          title: '补充商品图片',
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: '商品图片', extensions: ['png', 'jpg', 'jpeg'] }],
        });
        if (selected.canceled) return null;
        if (selected.filePaths.length > 60) throw new Error('每次最多补充 60 张图片');
        const { saveImage } = await import('./importer');
        const assets: Asset[] = [];
        const imageIssues: string[] = [];
        for (const file of selected.filePaths) {
          try {
            assets.push(await saveImage(file, assetsDir()));
          } catch (error) {
            imageIssues.push((error as Error).message);
          }
        }
        if (imageIssues.length)
          throw Object.assign(
            new Error(`所选图片未添加，${imageIssues.length} 张图片无法读取，请查看完整列表`),
            { imageIssues },
          );
        store.saveAssets(assets);
        return assets;
      });
      const guardAgent = () => {
        if (activeCollector?.busy) throw new Error('正在采集店铺商品，请等待采集结束或停止采集');
        if (shopLoginBusy) throw new Error('正在登录并核对店铺，请等待登录结束');
        if (agent.busy) throw new Error('Agent 正在读取和诊断任务，请等待诊断结束');
      };
      collector = new ShopCollector(
        path.join(app.getPath('userData'), 'collection-cache'),
        resource('templates', '商品资料模板.xlsx'),
        decryptShopPassword,
        (state) => {
          if (window && !window.isDestroyed()) window.webContents.send('collection:changed', state);
        },
        (shop) =>
          store
            .all<Shop>('shops')
            .some(
              (current) =>
                current.id === shop.id &&
                current.updatedAt === shop.updatedAt &&
                normalizePlatform(current.platform) === 'pdd',
            ),
      );
      // 淘宝侧与拼多多同一套语义（列表采集 → 勾选导出含图 Excel），
      // 只是模板换成淘宝版、校验按 taobao 平台。
      taobaoCollector = new TaobaoCollector(
        path.join(app.getPath('userData'), 'collection-cache'),
        resource('templates', '淘宝商品资料模板.xlsx'),
        decryptShopPassword,
        (state) => {
          if (window && !window.isDestroyed()) window.webContents.send('collection:changed', state);
        },
        (shop) =>
          store
            .all<Shop>('shops')
            .some(
              (current) =>
                current.id === shop.id &&
                current.updatedAt === shop.updatedAt &&
                normalizePlatform(current.platform) === 'taobao',
            ),
      );
      // 抖店与拼多多/淘宝同一套语义（读在售列表 → 勾选导出含图 Excel）。
      // 导出用的是抖店版商品资料模板，所以模板路径与缓存目录都要传进去。
      douyinCollector = new DouyinCollector(
        path.join(app.getPath('userData'), 'collection-cache'),
        resource('templates', '抖店商品资料模板.xlsx'),
        decryptShopPassword,
        (state) => {
          if (window && !window.isDestroyed()) window.webContents.send('collection:changed', state);
        },
        (shop) =>
          store
            .all<Shop>('shops')
            .some(
              (current) =>
                current.id === shop.id &&
                current.updatedAt === shop.updatedAt &&
                normalizePlatform(current.platform) === 'douyin',
            ),
      );
      activeCollector = collector;
      const mcpCacheDir = path.join(app.getPath('userData'), 'collection-cache-mcp');
      mcpPddCollector = new ShopCollector(
        mcpCacheDir,
        resource('templates', '商品资料模板.xlsx'),
        decryptShopPassword,
        () => {},
        (shop) =>
          store
            .all<Shop>('shops')
            .some(
              (current) =>
                current.id === shop.id &&
                current.updatedAt === shop.updatedAt &&
                normalizePlatform(current.platform) === 'pdd',
            ),
      );
      mcpTaobaoCollector = new TaobaoCollector(
        mcpCacheDir,
        resource('templates', '淘宝商品资料模板.xlsx'),
        decryptShopPassword,
        () => {},
        (shop) =>
          store
            .all<Shop>('shops')
            .some(
              (current) =>
                current.id === shop.id &&
                current.updatedAt === shop.updatedAt &&
                normalizePlatform(current.platform) === 'taobao',
            ),
      );
      mcpDouyinCollector = new DouyinCollector(
        mcpCacheDir,
        resource('templates', '抖店商品资料模板.xlsx'),
        decryptShopPassword,
        () => {},
        (shop) =>
          store
            .all<Shop>('shops')
            .some(
              (current) =>
                current.id === shop.id &&
                current.updatedAt === shop.updatedAt &&
                normalizePlatform(current.platform) === 'douyin',
            ),
      );
      handler('collection:state', () => activeCollector.state);
      handler('collection:cancel', () => activeCollector.cancel());
      handler(
        'collection:list',
        async (id: unknown) => {
          guardAgent();
          if (runner.isActive) throw Error('请等待当前商品任务结束，再采集店铺');
          const shop = store.all<Shop>('shops').find((s) => s.id === id);
          const platform = normalizePlatform(shop?.platform);
          // 抖店采集只读已登录的浏览器，不需要保存密码；拼多多/淘宝要驱动登录，仍然强制。
          if (!shop) throw Error('没有找到这家店铺');
          if (!shop.credentialsSaved && platform !== 'douyin')
            throw Error('请先到店铺管理保存账号密码');
          requireEnabledPlatform(shop.platform);
          activeCollector =
            platform === 'taobao'
              ? taobaoCollector
              : platform === 'douyin'
                ? douyinCollector
                : collector;
          return activeCollector.list(shop);
        },
        true,
      );
      handler(
        'collection:export',
        async (ids: unknown) => {
          guardAgent();
          if (runner.isActive) throw Error('请等待当前商品任务结束，再导出店铺商品');
          if (
            !Array.isArray(ids) ||
            !ids.length ||
            ids.length > 50 ||
            ids.some((id) => typeof id !== 'string') ||
            new Set(ids).size !== ids.length
          )
            throw Error('一次请选择 1 至 50 件商品导出');
          if (ids.some((id) => !activeCollector.state.goods.some((g) => g.goodsId === id)))
            throw Error('所选商品不在当前店铺列表');
          const single = ids.length === 1;
          const name = activeCollector.state.shopName.replace(/[\\/:*?"<>|]/g, '-').slice(0, 40);
          const selected = await dialog.showSaveDialog(window!, {
            title: single ? '保存商品 Excel' : '保存商品 Excel 压缩包',
            defaultPath: path.join(
              app.getPath('documents'),
              `${name}-${single ? ids[0] : '商品资料'}-${Date.now()}.${single ? 'xlsx' : 'zip'}`,
            ),
            filters: [
              {
                name: single ? '含图片 Excel' : 'Excel 压缩包',
                extensions: [single ? 'xlsx' : 'zip'],
              },
            ],
          });
          if (selected.canceled || !selected.filePath) return null;
          guardAgent();
          return activeCollector.export(ids, selected.filePath);
        },
        true,
      );
      handler('collection:folder', () => {
        if (activeCollector.state.outputPath && fs.existsSync(activeCollector.state.outputPath))
          shell.showItemInFolder(activeCollector.state.outputPath);
      });
      handler(
        'collection:library',
        async (input: { shopId: string; ids: string[] }) => {
          guardAgent();
          if (runner.isActive) throw Error('请等待当前商品任务结束，再采集店铺商品');
          if (activeCollector === douyinCollector)
            throw Error('抖店的店铺商品采集目前只支持导出 Excel，暂不支持存入商品库');
          if (
            activeCollector !== collector ||
            !input?.shopId ||
            input.shopId !== collector.state.shopId
          )
            throw Error('来源店铺已变化，请重新读取该店铺的在售列表');
          const shopId = input.shopId;
          const existing = new Set(
            store
              .all<Product>('products')
              .filter((p) => p.collectionSource?.shopId === shopId)
              .map((p) => p.collectionSource!.goodsId),
          );
          return collector.saveToLibrary(
            input.ids,
            (id) => existing.has(id),
            (product, goodsId, temporary) =>
              saveCollectedProduct(store, product, { shopId, goodsId }, temporary, assetsDir()),
          );
        },
        true,
      );
      handler(
        'products:save',
        (input: unknown) =>
          measureLocal('保存本机商品资料', async () => {
            guardAgent();
            store.saveProducts(sanitizeProducts(store, input));
            return workspace();
          }),
        true,
      );
      handler(
        'products:remove',
        (rawIds: unknown) =>
          measureLocal('删除本机商品资料', async () => {
            guardAgent();
            const ids = Array.isArray(rawIds)
              ? [
                  ...new Set(
                    rawIds.filter((id): id is string => typeof id === 'string' && id.trim() !== ''),
                  ),
                ]
              : [];
            if (!ids.length || ids.length > 500) throw Error('请选择 1 至 500 件有效商品');
            store.deleteProducts(ids);
            return workspace();
          }),
        true,
      );
      handler('bitbrowser:list', async (rawApiUrl?: unknown) => {
        const apiUrl =
          typeof rawApiUrl === 'string' && rawApiUrl.trim() ? rawApiUrl.trim() : undefined;
        try {
          const client = new BitBrowserClient(apiUrl);
          return await client.inspectProfiles();
        } catch (error) {
          return {
            available: false,
            message: (error as Error).message || '比特浏览器不可用',
            apiUrl: apiUrl || getDefaultBitBrowserApiUrl(),
            checkedAt: new Date().toISOString(),
            profiles: [],
          };
        }
      });
      handler('bitbrowser:get-config', () => ({
        apiUrl: getDefaultBitBrowserApiUrl(),
      }));
      handler(
        'bitbrowser:save-config',
        async (rawApiUrl: unknown) => {
          const normalized = normalizeBitBrowserApiUrl(
            typeof rawApiUrl === 'string' ? rawApiUrl : undefined,
          );
          store.saveSetting('bitbrowser', { apiUrl: normalized }, '');
          setDefaultBitBrowserApiUrl(normalized);
          const client = new BitBrowserClient(normalized);
          return await client.inspectProfiles();
        },
        true,
      );
      handler(
        'bitbrowser:open',
        async (payload: { profileId?: string; apiUrl?: string }) => {
          const profileId = String(payload?.profileId || '').trim();
          if (!profileId) throw new Error('请选择要打开的比特浏览器窗口');
          const apiUrl =
            typeof payload?.apiUrl === 'string' && payload.apiUrl.trim()
              ? payload.apiUrl.trim()
              : undefined;
          const client = new BitBrowserClient(apiUrl);
          return await client.openProfile(profileId);
        },
        true,
      );
      handler(
        'shops:bind-browser',
        (payload: { shopId?: string; browserProfile?: Shop['browserProfile'] | null }) => {
          guardAgent();
          const shopId = String(payload?.shopId || '').trim();
          const browserProfile =
            payload?.browserProfile === undefined ? null : payload.browserProfile;
          shopService.bindBrowser(shopId, browserProfile);
          return workspace();
        },
        true,
      );
      handler(
        'shops:save',
        async (raw: ShopInput) => {
          guardAgent();
          await shopService.save(raw);
          return workspace();
        },
        true,
      );
      handler(
        'shops:remove',
        (id: unknown) => {
          guardAgent();
          if (typeof id !== 'string' || !id) throw Error('店铺参数不正确');
          if (runner.isActive) throw Error('请先停止商品任务，再删除店铺');
          const collecting = activeCollector?.state;
          if (
            collecting &&
            collecting.shopId === id &&
            ['listing', 'exporting'].includes(collecting.status)
          )
            throw Error('正在采集这家店，请先停止采集，再删除店铺');
          if (!store.all<Shop>('shops').some((shop) => shop.id === id))
            throw Error('店铺不存在，可能已经被删除');
          store.deleteShop(id);
          return workspace();
        },
        true,
      );
      handler(
        'shops:install-templates',
        async (productId: unknown) => {
          if (typeof productId !== 'string' || !productId) throw new Error('商品参数不正确');
          const product = store.all<Product>('products').find((p) => p.id === productId);
          if (!product) throw new Error('商品不存在，请先保存资料');
          const shop = productShop(product);
          const read = platforms.forShop(shop).installTemplates;
          if (!read) throw new Error('当前平台不支持到店安装模板');
          await requireBrowser(shop.platform, shop);
          // 模板是店铺级的，随便哪个编辑页的下拉都一样；但换电脑时可能一条草稿都还没有，
          // 所以这里给一串候选地址：本商品最近 → 同店其它商品最近两件。全都失败由适配器给出可执行的提示。
          const drafts = store
            .all<Task>('tasks')
            .filter((t) => t.shopId === shop.id && t.goodsId && t.apiDraft?.commitId)
            .sort((a, b) => (a.time < b.time ? 1 : -1));
          const ordered = [
            ...drafts.filter((t) => t.productSnapshot?.id === product.id),
            ...drafts.filter((t) => t.productSnapshot?.id !== product.id),
          ];
          const editUrls = Array.from(
            new Set(
              ordered.map(
                (t) =>
                  `https://mms.pinduoduo.com/goods/goods_add/index?id=${t.apiDraft!.commitId}&goods_id=${t.goodsId}&type=edit`,
              ),
            ),
          );
          return read(shop, editUrls);
        },
        true,
      );
      handler(
        'shops:bind-template',
        async (input: { productId: string; template: { id: string; label: string } }) => {
          if (!input || typeof input.productId !== 'string' || !input.productId)
            throw new Error('模板参数不正确');
          const product = store.all<Product>('products').find((p) => p.id === input.productId);
          if (!product) throw new Error('商品不存在，请先保存资料');
          const template = input.template;
          if (!template || typeof template.id !== 'string' || !template.id.startsWith('SIST_'))
            throw new Error('模板编号不正确：应为后台的 SIST_ 开头 ID');
          const shop = productShop(product);
          store.bindInstallTemplate(shop.id, {
            id: template.id.slice(0, 200),
            label: String(template.label ?? '').slice(0, 200),
          });
          return workspace();
        },
        true,
      );
      handler(
        'shops:login',
        async (input: { id: string; mode: 'relogin' | 'check' }) => {
          guardAgent();
          if (runner.isActive) throw new Error('请先停止商品任务，再切换登录账号');
          if (!input || typeof input.id !== 'string' || !['relogin', 'check'].includes(input.mode))
            throw new Error('登录参数不正确');
          const shop = store.all<Shop>('shops').find((s) => s.id === input.id);
          // 抖店手机号走短信验证码：密码本来就不存，登录态靠浏览器，不能被「未保存密码」挡住。
          const loginPlatform = shop ? normalizePlatform(shop.platform) : 'pdd';
          const smsLogin = loginPlatform === 'douyin' && shop?.loginMode === 'sms';
          if (!shop?.credentialsSaved && !smsLogin) throw new Error('请先保存店铺账号密码');
          requireEnabledPlatform(shop.platform);
          if (input.mode === 'check' && lastLoginShopId !== shop.id)
            throw new Error('请先开始该店铺的重新登录');
          await requireBrowser(shop.platform, shop);
          guardAgent();
          if (runner.isActive) throw new Error('请先停止商品任务，再切换登录账号');
          // Recheck after connection detection, then reserve the browser before login work.
          shopLoginBusy = true;
          lastLoginShopId = shop.id;
          const start = performance.now();
          const result: ShopLoginResult = {
            shopId: shop.id,
            status: 'running',
            message: '正在连接浏览器',
            startedAt: new Date().toISOString(),
            events: [],
          };
          const emit = () => {
            if (window && !window.isDestroyed())
              window.webContents.send('shops:login-changed', result);
          };
          emit();
          try {
            const anchor = await platforms.forShop(shop).verifyLogin(shop, input.mode, (event) => {
              const index = result.events.findIndex(
                (e) => e.name === event.name && e.startedAt === event.startedAt,
              );
              if (index < 0) result.events.push(event);
              else result.events[index] = event;
              result.message = event.name;
              emit();
            });
            result.status = 'succeeded';
            const platformNow = normalizePlatform(shop.platform);
            // 核对通过即落库：以后只比后台编号，不再依赖页面文字怎么渲染。
            const bound =
              anchor?.mallId && anchor?.userId
                ? store.bindShopIdentity(shop.id, { mallId: anchor.mallId, userId: anchor.userId })
                : undefined;
            // 抖店的唯一身份是后台 shop_id：一个手机号可能有多家店，靠它区分。
            const douyinAnchor = anchor as { douyinShopId?: string; mallName?: string } | undefined;
            let douyinNote = '';
            if (platformNow === 'douyin') {
              const boundShopId = String(douyinAnchor?.douyinShopId || '').trim();
              if (boundShopId) {
                try {
                  const saved = store.bindDouyinShop(shop.id, {
                    shopId: boundShopId,
                    name: douyinAnchor?.mallName,
                  });
                  douyinNote = saved?.douyinShopId ? `；已绑定店铺编号 ${saved.douyinShopId}` : '';
                } catch (error) {
                  douyinNote = `；但编号 ${boundShopId} 没能绑定：${(error as Error).message}`;
                }
              } else {
                douyinNote = '；后台没有返回店铺编号，任务执行前还会再核对一次';
              }
            }
            result.message =
              (platformNow === 'douyin'
                ? `已核对抖店店铺「${douyinAnchor?.mallName || shop.name}」${douyinNote}`
                : platformNow === 'taobao'
                  ? `已登录千牛并核对店铺「${shop.name}」`
                  : shop.account.includes(':')
                    ? `已登录并核对「${shop.name}」及子账号`
                    : `已登录并核对「${shop.name}」；后台未提供可完整核对的登录账号`) +
              (bound?.mallId ? `；已绑定后台店铺 ${bound.mallId}` : '');
          } catch (error) {
            result.status = error instanceof ShopLoginError ? error.loginStatus : 'failed';
            result.errorCode = error instanceof ExecutionError ? error.code : undefined;
            result.message =
              error instanceof ExecutionError
                ? error.message
                : '登录操作未完成，请检查已连接浏览器和扩展连接后重试';
          } finally {
            result.durationMs = Math.round(performance.now() - start);
            shopLoginBusy = false;
            emit();
          }
          // Only status and step durations are recorded; credentials never leave the main process.
          fs.mkdirSync(path.join(app.getPath('userData'), 'login-records'), { recursive: true });
          fs.writeFileSync(
            path.join(app.getPath('userData'), 'login-records', `${Date.now()}.json`),
            JSON.stringify(result, null, 2),
            { mode: 0o600 },
          );
          return result;
        },
        true,
      );
      handler('concurrency:get', () => ({
        maxConcurrentShops: readMaxConcurrentShops(),
        activeShopIds: runner.activeShopIds,
      }));
      handler(
        'concurrency:set',
        (rawValue: unknown) => {
          const maxConcurrentShops = clampMaxConcurrentShops(rawValue);
          store.saveSetting('concurrency', { maxConcurrentShops }, '');
          return {
            maxConcurrentShops,
            activeShopIds: runner.activeShopIds,
          };
        },
        true,
      );
      handler(
        'tasks:prepare',
        (input: {
          shopId: string;
          productIds: string[];
          listingRule?: Shop['listingRule'] | null;
        }) =>
          measureLocal('选择店铺并建立任务', async () => {
            guardAgent();
            const targetShop = store.all<Shop>('shops').find((s) => s.id === input?.shopId);
            if (targetShop && runner.isShopBusy(targetShop.id, targetShop)) {
              throw new Error(
                targetShop.browserProfile?.provider === 'bitbrowser'
                  ? `店铺「${targetShop.name}」正在执行，请等待该店铺当前批次结束`
                  : '已连接浏览器正在执行，请等待当前任务结束',
              );
            }
            if (!targetShop && runner.isActive) {
              throw new Error('已连接浏览器正在执行，请等待当前任务结束');
            }
            await requireBrowser(targetShop?.platform, targetShop);
            guardAgent();
            if (targetShop && runner.isShopBusy(targetShop.id, targetShop)) {
              throw new Error(
                targetShop.browserProfile?.provider === 'bitbrowser'
                  ? `店铺「${targetShop.name}」正在执行，请等待该店铺当前批次结束`
                  : '已连接浏览器正在执行，请等待当前任务结束',
              );
            }
            const taskIds = prepareTasks(store, input);
            return { workspace: workspace(), taskIds };
          }),
        true,
      );
      handler(
        'tasks:run',
        async (ids: string[]) => {
          guardAgent();
          const allTasks = store.all<Task>('tasks');
          const allShops = store.all<Shop>('shops');
          const seenShops = new Set<string>();
          if (Array.isArray(ids) && ids.length) {
            for (const id of ids) {
              const task = allTasks.find((t) => t.id === id);
              const shop = task ? allShops.find((s) => s.id === task.shopId) : undefined;
              const key = shop?.id || `__platform:${task?.platform || 'pdd'}`;
              if (seenShops.has(key)) continue;
              seenShops.add(key);
              await requireBrowser(task?.platform ?? shop?.platform, shop);
            }
          } else {
            await requireBrowser(platformForTasks(ids), shopForTasks(ids));
          }
          guardAgent();
          runner.start(ids);
          return workspace();
        },
        true,
      );
      handler(
        'tasks:resume',
        async (id: string) => {
          guardAgent();
          await requireBrowser(platformForTasks([id]), shopForTasks([id]));
          guardAgent();
          runner.start([id]);
          return workspace();
        },
        true,
      );
      handler(
        'tasks:restart',
        async (id: string) => {
          guardAgent();
          await requireBrowser(platformForTasks([id]), shopForTasks([id]));
          guardAgent();
          runner.start([id], true);
          return workspace();
        },
        true,
      );
      handler(
        'tasks:confirm-shop',
        (id: string) => {
          guardAgent();
          runner.confirmShop(id);
          return workspace();
        },
        true,
      );
      handler(
        'tasks:update-product',
        (id: string) => {
          guardAgent();
          runner.updateProduct(id);
          return workspace();
        },
        true,
      );
      handler(
        'tasks:stop',
        (shopId?: unknown) => {
          runner.stop(typeof shopId === 'string' && shopId.trim() ? shopId.trim() : undefined);
          return workspace();
        },
        true,
      );
      handler(
        'tasks:clear-records',
        (ids: string[]) => {
          guardAgent();
          runner.clearRecords(ids, true);
          return workspace();
        },
        true,
      );
      handler(
        'tasks:restore-records',
        (ids: string[]) => {
          guardAgent();
          runner.clearRecords(ids, false);
          return workspace();
        },
        true,
      );
      handler('agent:config', () => agent.config());
      handler('agent:save', (input: AgentConfigInput) => agent.save(input), true);
      handler('agent:test', (input: AgentConfigInput) => agent.test(input));
      handler('agent:probeModels', (input: AgentConfigInput) => agent.probeModels(input));
      handler('categoryRecipes:list', () => categoryRecipes.list());
      handler(
        'categoryRecipes:detail',
        (input: { platform: 'pdd' | 'taobao' | 'douyin'; categoryKey: string }) => {
          const r = categoryRecipes.get(input.platform, String(input.categoryKey || ''));
          if (!r) return null;
          return {
            platform: r.platform,
            categoryKey: r.categoryKey,
            categoryPath: r.categoryPath,
            status: r.status,
            fieldAliases: r.fieldAliases,
            optionAliases: r.optionAliases,
            extractors: r.extractors,
            safeDefaults: r.safeDefaults,
            manualRequired: r.manualRequired,
          };
        },
      );
      handler(
        'categoryRecipes:setStatus',
        (input: {
          platform: 'pdd' | 'taobao' | 'douyin';
          categoryKey: string;
          status: 'verified' | 'active';
        }) => {
          const target = input.status === 'active' ? 'active' : 'verified';
          categoryRecipes.setStatus(input.platform, String(input.categoryKey || ''), target);
          return categoryRecipes.list();
        },
        true,
      );
      handler(
        'categoryRecipes:delete',
        (input: { platform: 'pdd' | 'taobao' | 'douyin'; categoryKey: string }) => {
          categoryRecipes.remove(input.platform, String(input.categoryKey || ''));
          return categoryRecipes.list();
        },
        true,
      );
      handler(
        'categoryRecipes:export',
        async (input: { platform: 'pdd' | 'taobao' | 'douyin'; categoryKey: string }) => {
          const json = categoryRecipes.exportJson(input.platform, String(input.categoryKey || ''));
          const safeName = `${input.platform}-${String(input.categoryKey || 'recipe').replace(/[^A-Za-z0-9\u4e00-\u9fa5_-]+/g, '_')}.json`;
          const pick = await dialog.showSaveDialog({
            title: '导出类目适配规则',
            defaultPath: safeName,
            filters: [{ name: 'JSON 类目规则', extensions: ['json'] }],
          });
          if (pick.canceled || !pick.filePath) return null;
          fs.writeFileSync(pick.filePath, json, 'utf8');
          return { path: pick.filePath };
        },
      );
      handler('categoryRecipes:import', async () => {
        const pick = await dialog.showOpenDialog({
          title: '导入类目适配规则',
          properties: ['openFile'],
          filters: [{ name: 'JSON 类目规则', extensions: ['json'] }],
        });
        if (pick.canceled || !pick.filePaths?.[0]) return null;
        const stat = fs.statSync(pick.filePaths[0]);
        if (stat.size > 512 * 1024) throw new Error('类目规则文件过大（上限 512KB）');
        const raw = fs.readFileSync(pick.filePaths[0], 'utf8');
        const saved = categoryRecipes.importJson(raw);
        const list = categoryRecipes.list();
        const imported = list.find(
          (item) => item.platform === saved.platform && item.categoryKey === saved.categoryKey,
        );
        return imported ? { imported, list } : null;
      });
      handler('aiImage:configGet', () => aiImageConfig.getSettings());
      handler(
        'aiImage:configSave',
        (input: ImageProviderPresetInput) => aiImageConfig.savePreset(input),
        true,
      );
      handler(
        'aiImage:configDelete',
        (id: string) => aiImageConfig.deletePreset(String(id || '')),
        true,
      );
      handler(
        'aiImage:configSetActive',
        (id: string) => aiImageConfig.setActive(String(id || '')),
        true,
      );
      handler('aiImage:configTest', async (input: ImageProviderPresetInput) => {
        const creds = await aiImageConfig.resolveCredentials(input?.id, input);
        return testProviderConnection({
          protocol: creds.protocol,
          baseUrl: creds.baseUrl,
          model: creds.model,
          apiKey: creds.apiKey,
        });
      });
      handler('aiImage:configProbeModels', async (input: ImageProviderPresetInput) => {
        const creds = await aiImageConfig.resolveCredentials(input?.id, {
          ...input,
          model: input?.model?.trim() || 'probe-placeholder',
        });
        return probeProviderModels({
          protocol: creds.protocol,
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          purpose: 'image',
        });
      });
      handler('category:listProfiles', (filter?: { platform?: PlatformId; shopId?: string }) =>
        categoryAdaptation.list(
          filter
            ? {
                ...(filter.platform ? { platform: normalizePlatform(filter.platform) } : {}),
                ...(filter.shopId ? { shopId: String(filter.shopId) } : {}),
              }
            : undefined,
        ),
      );
      handler(
        'category:deleteProfile',
        (id: string) => categoryAdaptation.remove(String(id || '')),
        true,
      );
      const probeAndAdaptCategory = async (input: {
        shopId: string;
        category: string;
        sampleTitle?: string;
        useAgent?: boolean;
      }) => {
        const shop = store.all<Shop>('shops').find((s) => s.id === String(input?.shopId || ''));
        if (!shop) throw new Error('请选择一个已配置的店铺');
        const catText = String(input?.category || '').trim();
        if (!catText) throw new Error('请填写要适配的目标类目名称或路径');
        const runtime = platforms.forShop(shop);
        if (!runtime.probeCategorySchema) {
          throw new Error(
            `当前平台（${platformMeta(shop.platform).label}）暂未开放一键类目探测，后续版本补齐`,
          );
        }
        const probed = await runtime.probeCategorySchema(shop, catText);
        let defaultValues: Record<string, string> = {};
        let unresolved: { name: string; reason: string }[] = [];
        let source: 'probe' | 'agent' = 'probe';
        if (input?.useAgent !== false && probed.properties.some((p) => p.required)) {
          const client = await getAgentModelClient();
          if (client) {
            const requiredSpecs = probed.properties.filter((p) => p.required);
            const mapped = await mapCategoryAttributesWithAgent({
              product: {
                title: String(input?.sampleTitle || probed.categoryPath).trim(),
                category: probed.categoryPath,
                brand: '无品牌',
                material: '',
                audience: '',
                foldable: '',
                skus: [{ spec: '默认规格', group: '99', single: '119', stock: '100' }],
                attributes: [],
              },
              categoryPath: probed.categoryPath,
              missingSpecs: requiredSpecs,
              modelClient: client,
            });
            defaultValues = mapped.mappings;
            unresolved = mapped.unresolved;
            if (Object.keys(defaultValues).length) source = 'agent';
          }
        }
        const profile = categoryAdaptation.upsert({
          platform: normalizePlatform(shop.platform),
          shopId: shop.id,
          shopName: shop.name,
          categoryPath: probed.categoryPath,
          catId: probed.catId,
          freightTemplates: probed.freightTemplates,
          shippingDefault: '48小时内发货',
          properties: probed.properties,
          defaultValues,
          source,
        });
        return {
          profile,
          mappedCount: Object.keys(defaultValues).length,
          unresolved,
        };
      };
      const copilotService = new CopilotService({
        store,
        adaptationStore: categoryAdaptation,
        getModelClient: async () => {
          const row = store.setting<{ baseUrl?: string; model?: string }>('agent');
          if (!row?.value?.baseUrl || !row?.value?.model || !row.secret) return null;
          const apiKey = await decryptSettingSecret(row.secret);
          const client = new ModelClient({
            baseUrl: row.value.baseUrl,
            model: row.value.model,
            apiKey,
          });
          return {
            modelName: row.value.model,
            complete: (m, t, s, o) => client.complete(m, t, s, o),
          };
        },
        probeAndAdaptCategory,
        getVisionBackend: async () => {
          try {
            const settings = await aiImageConfig.getSettings();
            const active = settings.presets.find((p) => p.id === settings.activeId);
            const geminiPreset =
              (active?.protocol === 'gemini' && active.keySaved ? active : undefined) ||
              settings.presets.find((p) => p.protocol === 'gemini' && p.keySaved);
            if (geminiPreset) {
              const creds = await aiImageConfig.resolveCredentials(geminiPreset.id);
              return {
                kind: 'gemini',
                baseUrl: creds.baseUrl,
                model: creds.model,
                apiKey: creds.apiKey,
              };
            }
          } catch {
            // 回退到设置页的 Agent 多模态模型
          }
          const row = store.setting<{ baseUrl?: string; model?: string }>('agent');
          if (!row?.value?.baseUrl || !row?.value?.model || !row.secret) return null;
          const apiKey = await decryptSettingSecret(row.secret);
          return {
            kind: 'openai_chat',
            baseUrl: row.value.baseUrl,
            model: row.value.model,
            apiKey,
          };
        },
        importImageFiles: (filePaths) => aiImageService.importImageFiles(filePaths),
      });
      handler(
        'category:probeAndAdapt',
        (input: { shopId: string; category: string; sampleTitle?: string; useAgent?: boolean }) =>
          probeAndAdaptCategory(input),
      );
      handler(
        'copilot:chat',
        (input: { messages: CopilotChatMessage[]; attachedAssets?: CopilotAttachedAsset[] }) =>
          copilotService.chat(input),
      );
      handler(
        'copilot:createAndStartTask',
        async (input: { productId: string; shopId: string }) => {
          const shopId = String(input?.shopId || '').trim();
          const productId = String(input?.productId || '').trim();
          const targetShop = store.all<Shop>('shops').find((s) => s.id === shopId);
          if (!targetShop) throw new Error('找不到目标店铺，请检查店铺管理');
          await requireBrowser(targetShop.platform, targetShop);
          guardAgent();
          if (runner.isShopBusy(targetShop.id, targetShop)) {
            throw new Error(
              targetShop.browserProfile?.provider === 'bitbrowser'
                ? `店铺「${targetShop.name}」正在执行，请等待该店铺当前批次结束`
                : '已连接浏览器正在执行，请等待当前任务结束',
            );
          }
          const taskIds = prepareTasks(store, { shopId: targetShop.id, productIds: [productId] });
          runner.start(taskIds);
          return { workspace: workspace(), taskIds };
        },
        true,
      );
      handler('copilot:pickFolder', async () => {
        const selected = await dialog.showOpenDialog(window!, {
          title: '选择要智能整理的商品素材文件夹',
          properties: ['openDirectory'],
        });
        if (selected.canceled || !selected.filePaths.length) return null;
        return selected.filePaths[0];
      });
      handler('copilot:resolveDroppedPaths', async (paths: unknown) => {
        if (!Array.isArray(paths)) return { folders: [], imageAssets: [] };
        const folders: string[] = [];
        const imagePaths: string[] = [];
        for (const raw of paths) {
          if (typeof raw !== 'string' || !raw.trim()) continue;
          try {
            const st = fs.statSync(raw);
            if (st.isDirectory()) folders.push(raw);
            else if (st.isFile() && /\.(png|jpe?g|webp)$/i.test(raw)) imagePaths.push(raw);
          } catch {
            // 忽略无效路径
          }
        }
        const imageAssets = imagePaths.length
          ? await aiImageService.importImageFiles(imagePaths.slice(0, 10))
          : [];
        return { folders: folders.slice(0, 3), imageAssets };
      });
      handler('category:exportTemplate', async (profileId: string) => {
        const profile = categoryAdaptation.list().find((p) => p.id === String(profileId || ''));
        if (!profile) throw new Error('找不到对应的类目适配档案');
        const templateName =
          profile.platform === 'taobao'
            ? '淘宝商品资料模板.xlsx'
            : profile.platform === 'douyin'
              ? '抖店商品资料模板.xlsx'
              : '商品资料模板.xlsx';
        const baseTemplate = resource('templates', templateName);
        if (!fs.existsSync(baseTemplate)) throw new Error(`安装包缺少底板模板：${templateName}`);
        const leaf = (profile.categoryPath.split('>').at(-1) || '类目')
          .replace(/[\\/:*?"<>|\s]+/g, '-')
          .slice(0, 30);
        const shopTag = (profile.shopName || profile.platform)
          .replace(/[\\/:*?"<>|\s]+/g, '-')
          .slice(0, 20);
        const saveRes = await dialog.showSaveDialog(window!, {
          title: '导出店铺类目专属标准 Excel 上传模板',
          defaultPath: path.join(app.getPath('downloads'), `${shopTag}-${leaf}-标准上传模板.xlsx`),
          filters: [{ name: 'Excel', extensions: ['xlsx'] }],
        });
        if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
        const bytes = await exportCategoryAdaptedTemplate(profile, baseTemplate, assetsDir());
        fs.writeFileSync(saveRes.filePath, bytes);
        return { canceled: false, filePath: saveRes.filePath };
      });
      handler('diagnostic:configGet', () => {
        const row = store.setting<{ endpointUrl?: string; updatedAt?: string }>(
          DIAGNOSTIC_UPLOAD_SETTING_ID,
        );
        return {
          endpointUrl: String(row?.value?.endpointUrl || ''),
          updatedAt: row?.value?.updatedAt,
        };
      });
      handler(
        'diagnostic:configSave',
        (input: { endpointUrl?: string }) => {
          const raw = String(input?.endpointUrl || '').trim();
          const endpointUrl = raw ? validateDiagnosticUploadUrl(raw) : '';
          const updatedAt = new Date().toISOString();
          store.saveSetting(DIAGNOSTIC_UPLOAD_SETTING_ID, { endpointUrl, updatedAt }, '');
          return { endpointUrl, updatedAt };
        },
        true,
      );
      handler(
        'diagnostic:build',
        (input: {
          taskId?: string;
          platform?: PlatformId;
          categoryPath?: string;
          userNote?: string;
        }) => {
          const task = input?.taskId
            ? store.all<Task>('tasks').find((t) => t.id === String(input.taskId))
            : undefined;
          const shop = task
            ? store.all<Shop>('shops').find((s) => s.id === task.shopId)
            : undefined;
          const platform = normalizePlatform(input?.platform || shop?.platform || 'pdd');
          const catPath = String(
            input?.categoryPath || task?.productSnapshot?.category || '',
          ).trim();
          const profile = catPath
            ? categoryAdaptation.find(platform, shop?.id || '', catPath)
            : undefined;
          return buildSanitizedDiagnosticBundle({
            appVersion: app.getVersion(),
            platform,
            task: task || null,
            categoryPath: catPath || profile?.categoryPath || '',
            catId: profile?.catId,
            propertySpecs: profile?.properties || [],
            userNote: input?.userNote,
          });
        },
      );
      handler('diagnostic:export', async (bundle: DiagnosticBundle) => {
        if (!bundle || typeof bundle !== 'object') throw new Error('诊断包内容无效');
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const saveRes = await dialog.showSaveDialog(window!, {
          title: '导出脱敏诊断包（JSON）',
          defaultPath: path.join(
            app.getPath('downloads'),
            `diagnostic-${bundle.platform || 'app'}-${ts}.json`,
          ),
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
        fs.writeFileSync(saveRes.filePath, JSON.stringify(bundle, null, 2), 'utf8');
        return { canceled: false, filePath: saveRes.filePath };
      });
      handler(
        'diagnostic:upload',
        async (input: { bundle: DiagnosticBundle; endpointUrl?: string }) => {
          const saved = store.setting<{ endpointUrl?: string }>(DIAGNOSTIC_UPLOAD_SETTING_ID);
          const url = String(input?.endpointUrl || saved?.value?.endpointUrl || '').trim();
          return uploadDiagnosticBundle(input.bundle, url);
        },
      );
      handler('aiImage:pickRefImages', async () => {
        const selected = await dialog.showOpenDialog(window!, {
          title: '选择产品实拍参考图（最多 5 张）',
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: '商品图片', extensions: ['png', 'jpg', 'jpeg'] }],
        });
        if (selected.canceled || !selected.filePaths.length) return null;
        return aiImageService.importImageFiles(selected.filePaths.slice(0, 5));
      });
      handler('aiImage:importRefPaths', async (paths: unknown) => {
        if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string')) {
          throw new Error('请选择有效的图片文件');
        }
        return aiImageService.importImageFiles(paths.slice(0, 5));
      });
      handler('aiImage:pickLocalResult', async () => {
        const selected = await dialog.showOpenDialog(window!, {
          title: '选择要混排的本地商品图片',
          properties: ['openFile'],
          filters: [{ name: '商品图片', extensions: ['png', 'jpg', 'jpeg'] }],
        });
        if (selected.canceled || !selected.filePaths.length) return null;
        const assets = await aiImageService.importImageFiles([selected.filePaths[0]]);
        return assets[0] || null;
      });
      handler(
        'aiImage:generateTitles',
        (input: { platforms: any; productDescription: string; currentTitle?: string }) =>
          aiImageService.generateTitles({
            platforms: Array.isArray(input?.platforms)
              ? input.platforms.map((p: unknown) => normalizePlatform(p))
              : ['pdd'],
            productDescription: String(input?.productDescription || ''),
            currentTitle: typeof input?.currentTitle === 'string' ? input.currentTitle : undefined,
          }),
      );
      handler('aiImage:planSlots', (input: AiImagePlanRequest) => aiImageService.planSlots(input));
      handler('aiImage:generateSlot', (input: AiImageGenerateSlotRequest) =>
        aiImageService.generateSlot(input),
      );
      handler(
        'aiImage:distillStyle',
        (input: {
          assetId: string;
          slotKind?: 'auto' | 'hero' | 'carousel' | 'detail';
          hintName?: string;
        }) => aiImageService.distillStyle(input),
      );
      handler('aiImage:distillProductSuite', (input: { productId: string }) =>
        aiImageService.distillProductSuite(input),
      );
      handler('aiImage:cancel', () => aiImageService.cancelActiveGenerations());
      handler(
        'aiImage:commitProduct',
        (input: AiImageCommitRequest) => {
          const { product, issues } = aiImageService.commitProduct(input);
          const ws = workspace();
          if (window && !window.isDestroyed()) window.webContents.send('workspace:changed', ws);
          return { workspace: ws, product, issues };
        },
        true,
      );
      handler('agent:diagnose', async (input: { id: string; includePage: boolean }) => {
        if (!input || typeof input.id !== 'string' || typeof input.includePage !== 'boolean')
          throw new Error('诊断参数不正确');
        await agent.diagnose(input.id, input.includePage);
        return workspace();
      });
      handler(
        'agent:confirm',
        (input: { id: string; diagnosisId: string; proposalIndex: number }) => {
          guardAgent();
          if (!input || typeof input.id !== 'string' || typeof input.diagnosisId !== 'string')
            throw new Error('确认参数不正确');
          const proposal = agent.proposal(input.id, input.diagnosisId, input.proposalIndex);
          if (proposal.action !== 'resume' && proposal.action !== 'readback')
            throw new Error('请在商品资料或已连接浏览器中核对并修改');
          const t = store.all<Task>('tasks').find((t) => t.id === input.id)!;
          t.logs = [
            ...(t.logs || []),
            {
              time: new Date().toISOString(),
              message: `运营确认 Agent 建议：${proposal.action === 'readback' ? '核对原草稿' : '继续原任务'}`,
            },
          ];
          store.updateTask(t);
          runner.start([input.id]);
          return workspace();
        },
        true,
      );
      handler('tasks:evidence', async (id: string) => {
        const t = store.all<Task>('tasks').find((t) => t.id === id);
        if (!t?.evidence) throw new Error('尚无草稿保存截图');
        await shell.openPath(t.evidence);
      });
      handler(
        'template:download',
        async (input: { kind?: 'blank' | 'example'; platform?: unknown } = {}) => {
          const kind = input?.kind === 'example' ? 'example' : 'blank';
          const platform = normalizePlatform(input?.platform);
          requireEnabledPlatform(platform);
          // 拼多多、天猫、抖店的发品表单字段各不相同，模板不能通用，各带一份。
          const names: Record<string, { blank: string; example: string }> = {
            pdd: { blank: '商品资料模板.xlsx', example: '商品资料示例.xlsx' },
            taobao: { blank: '淘宝商品资料模板.xlsx', example: '淘宝商品资料示例.xlsx' },
            douyin: { blank: '抖店商品资料模板.xlsx', example: '抖店商品资料示例.xlsx' },
          };
          const name = (names[platform] || names.pdd)[kind];
          const label = platformMeta(platform).label;
          const result = await dialog.showSaveDialog(window!, {
            title: kind === 'example' ? `保存${label}商品资料示例` : `保存${label}商品资料模板`,
            defaultPath: path.join(app.getPath('downloads'), name),
            filters: [{ name: 'Excel', extensions: ['xlsx'] }],
          });
          if (result.canceled || !result.filePath) return false;
          const source = resource('templates', name);
          if (!fs.existsSync(source)) throw new Error(`安装包缺少${label}模板文件：${name}`);
          fs.copyFileSync(source, result.filePath);
          return true;
        },
      );
      handler('workspace:folder', async () => {
        await shell.openPath(app.getPath('userData'));
      });
      const emitWorkspaceChanged = () => {
        if (window && !window.isDestroyed()) {
          window.webContents.send('workspace:changed', workspace());
        }
      };
      mcpServer = new LocalMcpServer({
        version: app.getVersion(),
        templatesDir: resource('templates'),
        loadConfig: () =>
          store.setting<{ enabled: boolean; port: number; token: string }>('mcp')?.value,
        saveConfig: (config) => store.saveSetting('mcp', config, ''),
        browserConnection: () => bridgeSetup.check(),
        isRunnerActive: () => runner.isActive,
        listShops: () => store.all<Shop>('shops').sort((a, b) => a.name.localeCompare(b.name)),
        listProducts: () =>
          store
            .all<Product>('products')
            .sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || '')),
        listTasks: () => store.all<Task>('tasks').sort((a, b) => b.time.localeCompare(a.time)),
        importPaths: async (rawPaths, autoSave) => {
          if (importing) throw new Error('正在读取资料，请稍候');
          if (rawPaths.length > 200) throw new Error('一次最多导入 200 个文件');
          importing = true;
          try {
            let data: { files?: string[]; folder?: string; withImages: boolean };
            const firstStat = fs.existsSync(rawPaths[0]) ? fs.statSync(rawPaths[0]) : null;
            if (rawPaths.length === 1 && firstStat?.isDirectory()) {
              data = { folder: rawPaths[0], withImages: true };
            } else {
              const xlsxFiles = rawPaths.filter(
                (p) =>
                  p.toLowerCase().endsWith('.xlsx') && fs.existsSync(p) && fs.statSync(p).isFile(),
              );
              if (!xlsxFiles.length) throw new Error('未找到有效的 .xlsx 文件或文件夹');
              data = { files: xlsxFiles, withImages: false };
            }
            const parsed = await workerImport(data);
            const warnings = (parsed.failures || []).map((f) =>
              f.file ? `${f.file}: ${f.reason}` : f.reason,
            );
            if (!parsed.products.length) {
              throw new Error(warnings[0] || '未解析到可导入的商品资料');
            }
            if (autoSave) {
              await enqueueSerial(() => {
                guardAgent();
                store.saveProducts(sanitizeProducts(store, parsed.products), parsed.assets);
                emitWorkspaceChanged();
              });
            }
            return {
              products: parsed.products,
              warnings,
              saved: autoSave,
            };
          } finally {
            importing = false;
          }
        },
        upsertProduct: (input) =>
          enqueueSerial(async () => {
            guardAgent();
            const existing = store.all<Product>('products');
            const id = typeof input.id === 'string' ? input.id.trim() : '';
            const code = typeof input.code === 'string' ? input.code.trim() : '';
            if (!code) throw new Error('商品编码 code 不能为空');
            const prev = existing.find((p) => (id && p.id === id) || p.code === code);
            const images: Record<string, Asset> = { ...(prev?.images || {}) };
            const newAssets: Asset[] = [];
            const attachLocalImage = async (filePath: string, stem: string): Promise<string> => {
              const trimmed = filePath.trim();
              if (!trimmed) return '';
              const asset = await saveImage(trimmed, assetsDir());
              newAssets.push(asset);
              const key = `${stem}.${asset.format}`;
              images[key] = { ...asset, name: key };
              return key;
            };

            let main = prev?.main ? [...prev.main] : [];
            if (Array.isArray(input.mainImagePaths)) {
              main = [];
              const paths = input.mainImagePaths.filter(
                (v): v is string => typeof v === 'string' && v.trim() !== '',
              );
              for (let i = 0; i < paths.length; i++) {
                main.push(await attachLocalImage(paths[i], `main-${i + 1}`));
              }
            }

            let detail = prev?.detail ? [...prev.detail] : [];
            if (Array.isArray(input.detailImagePaths)) {
              detail = [];
              const paths = input.detailImagePaths.filter(
                (v): v is string => typeof v === 'string' && v.trim() !== '',
              );
              for (let i = 0; i < paths.length; i++) {
                detail.push(await attachLocalImage(paths[i], `detail-${i + 1}`));
              }
            }

            const normalizedSkus: Product['skus'] = Array.isArray(input.skus)
              ? await Promise.all(
                  input.skus
                    .filter((item): item is Record<string, unknown> =>
                      Boolean(item && typeof item === 'object'),
                    )
                    .map(async (item, index) => {
                      const options = Array.isArray(item.options)
                        ? item.options
                            .filter((o): o is Record<string, unknown> =>
                              Boolean(o && typeof o === 'object'),
                            )
                            .map((o) => ({
                              name: typeof o.name === 'string' ? o.name.trim() : '',
                              value: typeof o.value === 'string' ? o.value.trim() : '',
                            }))
                            .filter((o) => o.name && o.value)
                        : undefined;
                      const specFromOptions = options?.length
                        ? options.map((o) => `${o.name}:${o.value}`).join(' / ')
                        : '';
                      let imageKey = typeof item.image === 'string' ? item.image.trim() : '';
                      if (typeof item.imagePath === 'string' && item.imagePath.trim()) {
                        imageKey = await attachLocalImage(item.imagePath, `sku-${index + 1}`);
                      }
                      return {
                        spec:
                          typeof item.spec === 'string' && item.spec.trim()
                            ? item.spec.trim()
                            : specFromOptions,
                        ...(options?.length ? { options } : {}),
                        group:
                          typeof item.group === 'string' || typeof item.group === 'number'
                            ? String(item.group)
                            : '',
                        single:
                          typeof item.single === 'string' || typeof item.single === 'number'
                            ? String(item.single)
                            : '',
                        stock:
                          typeof item.stock === 'string' || typeof item.stock === 'number'
                            ? String(item.stock)
                            : '',
                        ...(typeof item.code === 'string' ? { code: item.code } : {}),
                        ...(imageKey ? { image: imageKey } : {}),
                      };
                    }),
                )
              : prev?.skus || [];

            const attributes = Array.isArray(input.attributes)
              ? input.attributes
                  .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
                  .map((a) => ({
                    name: typeof a.name === 'string' ? a.name.trim() : '',
                    value:
                      typeof a.value === 'string' || typeof a.value === 'number'
                        ? String(a.value).trim()
                        : '',
                    required: Boolean(a.required),
                  }))
                  .filter((a) => a.name && a.value)
              : prev?.attributes;

            const rawServices =
              input.services && typeof input.services === 'object'
                ? (input.services as Record<string, unknown>)
                : undefined;
            const services = rawServices
              ? {
                  sevenDay:
                    typeof rawServices.sevenDay === 'string'
                      ? rawServices.sevenDay
                      : prev?.services?.sevenDay || '',
                  invoice:
                    typeof rawServices.invoice === 'string'
                      ? rawServices.invoice
                      : prev?.services?.invoice || '',
                  authenticity:
                    typeof rawServices.authenticity === 'string'
                      ? rawServices.authenticity
                      : prev?.services?.authenticity || '',
                }
              : prev?.services;

            const merged: Product = {
              ...(prev || {}),
              id: prev?.id || id || randomUUID(),
              code,
              title: typeof input.title === 'string' ? input.title : prev?.title || '',
              category: typeof input.category === 'string' ? input.category : prev?.category || '',
              brand: typeof input.brand === 'string' ? input.brand : prev?.brand || '',
              freight: typeof input.freight === 'string' ? input.freight : prev?.freight || '',
              shipping:
                typeof input.shipping === 'string' ? input.shipping : prev?.shipping || '48小时',
              reference:
                typeof input.reference === 'string' ? input.reference : prev?.reference || '',
              discount: typeof input.discount === 'string' ? input.discount : prev?.discount || '',
              material: typeof input.material === 'string' ? input.material : prev?.material || '',
              audience: typeof input.audience === 'string' ? input.audience : prev?.audience || '',
              foldable: typeof input.foldable === 'string' ? input.foldable : prev?.foldable || '',
              skuCode: typeof input.skuCode === 'string' ? input.skuCode : prev?.skuCode || '',
              shortTitle:
                typeof input.shortTitle === 'string' ? input.shortTitle : prev?.shortTitle,
              expectedShop:
                typeof input.expectedShop === 'string'
                  ? input.expectedShop
                  : prev?.expectedShop || '',
              templateFormat:
                input.templateFormat === 'v2' ||
                input.templateFormat === 'taobao-v1' ||
                input.templateFormat === 'douyin-v1'
                  ? input.templateFormat
                  : prev?.templateFormat || 'v2',
              source: prev?.source || 'manual',
              demo: prev?.demo ?? false,
              main,
              detail,
              images,
              ...(attributes ? { attributes } : {}),
              ...(services ? { services } : {}),
              skus: normalizedSkus,
            };
            if (newAssets.length) store.saveAssets(newAssets);
            const [sanitized] = sanitizeProducts(store, [merged]);
            store.saveProducts([sanitized]);
            emitWorkspaceChanged();
            return sanitized;
          }),
        prepareAndRunDrafts: ({ shopId, productIds }) =>
          enqueueSerial(async () => {
            guardAgent();
            const shop = store.all<Shop>('shops').find((s) => s.id === shopId);
            if (!shop) throw new Error(`未找到目标店铺：${shopId}`);
            if (runner.isShopBusy(shop.id, shop)) {
              throw new Error(
                shop.browserProfile?.provider === 'bitbrowser'
                  ? `店铺「${shop.name}」正在执行，请等待该店铺当前批次结束`
                  : '已连接浏览器正在执行，请等待当前任务结束',
              );
            }
            await requireBrowser(shop.platform, shop);
            guardAgent();
            if (runner.isShopBusy(shop.id, shop)) {
              throw new Error(
                shop.browserProfile?.provider === 'bitbrowser'
                  ? `店铺「${shop.name}」正在执行，请等待该店铺当前批次结束`
                  : '已连接浏览器正在执行，请等待当前任务结束',
              );
            }
            const taskIds = prepareTasks(store, { shopId, productIds });
            runner.start(taskIds);
            emitWorkspaceChanged();
            const byId = new Set(taskIds);
            const tasks = store.all<Task>('tasks').filter((t) => byId.has(t.id));
            return { taskIds, tasks };
          }),
        readShopListings: ({ shopId, refresh }) =>
          enqueueSerial(async () => {
            guardAgent();
            if (runner.isActive) throw new Error('请等待当前商品任务结束，再读取店铺上架信息');
            if (activeCollector?.busy) throw new Error('桌面端正在采集店铺商品，请等待完成后重试');
            const shop = store.all<Shop>('shops').find((s) => s.id === shopId);
            if (!shop) throw new Error(`未找到目标店铺：${shopId}`);
            const platform = normalizePlatform(shop.platform);
            if (!shop.credentialsSaved && platform !== 'douyin') {
              throw new Error('请先到店铺管理保存该店铺的账号密码');
            }
            requireEnabledPlatform(shop.platform);
            // 使用 MCP 专用隔离采集器，绝不修改桌面 UI 的 activeCollector 或推送 collection:changed。
            const targetCollector =
              platform === 'taobao'
                ? mcpTaobaoCollector
                : platform === 'douyin'
                  ? mcpDouyinCollector
                  : mcpPddCollector;
            if (
              !refresh &&
              targetCollector.state.shopId === shop.id &&
              targetCollector.state.goods.length > 0
            ) {
              return targetCollector.state;
            }
            return targetCollector.list(shop);
          }),
        readShopListingDetail: ({ shopId, goodsId, saveToLibrary }) =>
          enqueueSerial(async () => {
            guardAgent();
            if (runner.isActive) throw new Error('请等待当前商品任务结束，再读取商品详情');
            if (activeCollector?.busy) throw new Error('桌面端正在采集店铺商品，请等待完成后重试');
            const shop = store.all<Shop>('shops').find((s) => s.id === shopId);
            if (!shop) throw new Error(`未找到目标店铺：${shopId}`);
            const platform = normalizePlatform(shop.platform);
            if (!shop.credentialsSaved && platform !== 'douyin') {
              throw new Error('请先到店铺管理保存该店铺的账号密码');
            }
            requireEnabledPlatform(shop.platform);
            const mcpBase = path.join(app.getPath('userData'), 'collection-cache-mcp');
            fs.mkdirSync(mcpBase, { recursive: true, mode: 0o700 });
            const tempDir = fs.mkdtempSync(path.join(mcpBase, 'detail-'));
            try {
              let product: Product;
              let warnings: string[] = [];
              let sourceAssetDir = tempDir;
              if (platform === 'taobao') {
                const res = await mcpTaobaoCollector.readDetail(shop, goodsId, tempDir);
                product = res.product;
                warnings = res.warnings;
              } else if (platform === 'douyin') {
                const res = await mcpDouyinCollector.readDetail(shop, goodsId);
                product = res.product;
                warnings = res.warnings;
                sourceAssetDir = res.assetsDir;
              } else {
                const res = await mcpPddCollector.readDetail(shop, goodsId, tempDir);
                product = res.product;
                warnings = res.warnings;
              }
              if (saveToLibrary) {
                saveCollectedProduct(
                  store,
                  product,
                  { shopId, goodsId },
                  sourceAssetDir,
                  assetsDir(),
                );
                emitWorkspaceChanged();
              }
              return { product, warnings, savedToLibrary: saveToLibrary };
            } finally {
              fs.rmSync(tempDir, { recursive: true, force: true });
            }
          }),
        importShopListingsToLibrary: ({ shopId, goodsIds }) =>
          enqueueSerial(async () => {
            guardAgent();
            if (runner.isActive) throw new Error('请等待当前商品任务结束，再采集店铺商品');
            if (activeCollector?.busy) throw new Error('桌面端正在采集店铺商品，请等待完成后重试');
            const shop = store.all<Shop>('shops').find((s) => s.id === shopId);
            if (!shop) throw new Error(`未找到目标店铺：${shopId}`);
            const platform = normalizePlatform(shop.platform);
            if (platform !== 'pdd') {
              throw new Error(
                `${platformMeta(platform).label}请使用 read_shop_listing_detail(shopId, goodsId, saveToLibrary=true) 读取完整详情并存入商品库`,
              );
            }
            if (mcpPddCollector.state.shopId !== shopId) {
              throw new Error('请先调用 read_shop_listings 读取该店铺的在售列表');
            }
            const existing = new Set(
              store
                .all<Product>('products')
                .filter((p) => p.collectionSource?.shopId === shopId)
                .map((p) => p.collectionSource!.goodsId),
            );
            const result = await mcpPddCollector.saveToLibrary(
              goodsIds,
              (id) => existing.has(id),
              (product, goodsId, temporary) =>
                saveCollectedProduct(store, product, { shopId, goodsId }, temporary, assetsDir()),
            );
            emitWorkspaceChanged();
            return result;
          }),
        stopTasks: () =>
          enqueueSerial(() => {
            runner.stop();
            emitWorkspaceChanged();
          }),
        aiImage: {
          getConfig: () => aiImageConfig.getSettings(),
          importRefPaths: (paths) => aiImageService.importImageFiles(paths),
          generateTitles: (input) => aiImageService.generateTitles(input),
          planSlots: (input) => aiImageService.planSlots(input),
          generateSlot: (input) => aiImageService.generateSlot(input),
          generateBatch: (input) => aiImageService.generateBatch(input),
          previewAsset: (assetId) => aiImageService.previewAsset(assetId),
          assetFilePath: (assetId) => aiImageService.assetFilePath(assetId),
          commitProduct: (input) => {
            const res = aiImageService.commitProduct(input);
            emitWorkspaceChanged();
            return res;
          },
        },
      });
      await mcpServer.init();
      handler('mcp:status', () => mcpServer.status());
      handler('mcp:update', (input: { enabled?: boolean; port?: number; rotateToken?: boolean }) =>
        mcpServer.update(input || {}),
      );
      handler('mcp:copy-config', () => {
        const st = mcpServer.status();
        const snippet = JSON.stringify(
          {
            mcpServers: {
              'goods-workspace': {
                url: st.url,
                headers: {
                  Authorization: `Bearer ${st.token}`,
                },
              },
            },
          },
          null,
          2,
        );
        clipboard.writeText(snippet);
        return snippet;
      });
      handler('mcp:copy-prompt', () => {
        const st = mcpServer.status();
        const text = `${LISTING_SOP_TEXT}\n\n当前本机 MCP 地址：${st.url}`;
        clipboard.writeText(text);
        return text;
      });
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          ...(process.platform === 'darwin'
            ? [
                {
                  label: '电商批量上架助手',
                  submenu: [
                    { role: 'about' as const, label: '关于电商批量上架助手' },
                    { type: 'separator' as const },
                    { role: 'quit' as const, label: '退出电商批量上架助手' },
                  ],
                },
              ]
            : []),
          {
            label: '编辑',
            submenu: [
              { role: 'undo' },
              { role: 'redo' },
              { type: 'separator' },
              { role: 'cut' },
              { role: 'copy' },
              { role: 'paste' },
              { role: 'selectAll' },
            ],
          },
          {
            label: '显示',
            submenu: [
              { role: 'reload' },
              { role: 'resetZoom' },
              { role: 'zoomIn' },
              { role: 'zoomOut' },
              { role: 'togglefullscreen' },
            ],
          },
        ]),
      );
      await createWindow();
      // 首次安装/版本变化后自动自检：环境不合格先告诉人，别等任务跑一半才失败。
      setTimeout(() => void autoEnvCheck(), 1500);
      await acknowledgeAutomaticInstall(
        path.join(app.getPath('userData'), 'updates'),
        app.getVersion(),
        app.getPath('exe'),
      );
      try {
        const resultFile = path.join(app.getPath('userData'), 'updates/install-result.json');
        const result = JSON.parse(fs.readFileSync(resultFile, 'utf8').replace(/^\uFEFF/, ''));
        if (result.status === 'error') {
          fs.renameSync(resultFile, `${resultFile}.${Date.now()}.handled`);
          void dialog.showMessageBox(window!, {
            type: 'error',
            title: '自动更新未完成',
            message: '请重试更新或选择手动安装，已保存的商品与店铺数据保留。',
          });
        }
      } catch {
        /* No previous installation failure. */
      }
      void updater.check();
      updateTimer = setInterval(
        () => {
          if (
            !installingUpdate &&
            !['ready', 'downloading', 'checking'].includes(updater.state.status)
          )
            void updater.check();
        },
        30 * 60 * 1000,
      );
      updateTimer.unref();
      app.on('activate', () => {
        if (!window) void createWindow();
      });
    })
    .catch(() => {
      dialog.showErrorBox(
        '启动失败',
        '本机资料库无法打开。请保留应用数据并检查磁盘空间或文件权限。',
      );
      app.quit();
    });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    void mcpServer?.stop();
    mcpPddCollector?.cancel();
    mcpTaobaoCollector?.cancel();
    mcpDouyinCollector?.cancel();
    activeCollector?.cancel();
    if (updateTimer) clearInterval(updateTimer);
    updater?.cancel();
    store?.close();
  });
}
