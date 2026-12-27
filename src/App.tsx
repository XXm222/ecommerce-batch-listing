import { useDeferredValue, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Boxes,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Globe,
  HardDrive,
  Inbox,
  LoaderCircle,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Store,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BitBrowserListResult,
  BrowserConnectionStatus,
  EnvCheckReport,
  Product,
  Shop,
  ShopBrowserProfile,
  TaskUpdate,
  Workspace,
  UpdateState,
} from './types';
import { AppUpdates } from './AppUpdates';
import { ShopCollection } from './ShopCollection';
import { TaskRecords } from './TaskRecords';
import { TaskProgress } from './TaskProgress';
import { batchProgress, taskIsHistory } from './task-progress';
import { AgentSettings } from './AgentSettings';
import { AiCopilotDrawer } from './AiCopilotDrawer';
import { DiagnosticReportModal } from './DiagnosticReportModal';
import { AiImageProviderModal } from './AiImageProviderModal';
import { AiImageStudio } from './AiImageStudio';
import { ShopLogin } from './ShopLogin';
import { BrowserSetup } from './BrowserSetup';
import { BitBrowserManager, BitBrowserPickerModal } from './BitBrowserManager';
import { Settings } from './Settings';
import { EnvCheckDialog } from './EnvCheck';
import {
  DOUYIN_TEMPLATE_FORMAT,
  TAOBAO_TEMPLATE_FORMAT,
  isDouyinProduct,
  isTaobaoProduct,
  lowestPrice,
  missingSkuImages,
  problems,
} from './domain';
import { preflightNotice } from './product-checks';
import {
  DEFAULT_PLATFORM,
  PLATFORM_ORDER,
  normalizePlatform,
  platformMeta,
  type PlatformId,
} from './platforms';
import { productList } from './product-list';
import { mergeWorkspace, applyTaskUpdate } from './workspace-state';
import { TemplateDownload } from './TemplateDownload';
import { SandboxTest } from './SandboxTest';
import {
  Modal,
  Recognition,
  ShopEditor,
  ShopManagement,
  ShopPicker,
  type ShopPickerSelection,
  Status,
} from './components';

type Page =
  'products' | 'ai-image' | 'shops' | 'browsers' | 'tasks' | 'collection' | 'settings' | 'sandbox';
const pages: Record<Page, string> = {
  products: '商品资料',
  'ai-image': 'AI 生图',
  shops: '店铺管理',
  browsers: '浏览器管理',
  tasks: '执行记录',
  collection: '店铺商品采集',
  settings: '设置',
  sandbox: '隔离测试',
};
const initial: Workspace = {
  products: [],
  shops: [],
  tasks: [],
  version: '',
  encryptionAvailable: false,
};
const progressStorage = 'goods-execution-progress-v1';
function savedProgressIds(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(progressStorage) || '[]');
    return Array.isArray(ids) && ids.length <= 200 && ids.every((id) => typeof id === 'string')
      ? [...new Set(ids)]
      : [];
  } catch {
    return [];
  }
}
export default function App() {
  const [data, setData] = useState(initial);
  const [page, setPage] = useState<Page>('products');
  const [search, setSearch] = useState('');
  const deferred = useDeferredValue(search);
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState(new Set<string>());
  const [pending, setPending] = useState<Product[] | null>(null);
  const [pendingAutoPickIds, setPendingAutoPickIds] = useState<string[]>([]);
  const [activeShopId, setActiveShopId] = useState('');
  const [loginShop, setLoginShop] = useState<Shop | null>(null);
  const [browserStatus, setBrowserStatus] = useState<BrowserConnectionStatus | null>(null);
  const [bitStatus, setBitStatus] = useState<BitBrowserListResult | null>(null);
  const [browserSetup, setBrowserSetup] = useState(false);
  const [checkingBrowser, setCheckingBrowser] = useState(false);
  const [agentSettings, setAgentSettings] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [diagnosticCtx, setDiagnosticCtx] = useState<{
    taskId?: string;
    platform?: PlatformId;
    categoryPath?: string;
  } | null>(null);
  const [aiImageSettingsOpen, setAiImageSettingsOpen] = useState(false);
  const [shopEditor, setShopEditor] = useState<Shop | 'new' | null>(null);
  const [quickBindShop, setQuickBindShop] = useState<Shop | null>(null);
  const [newShopPlatform, setNewShopPlatform] = useState<PlatformId>(DEFAULT_PLATFORM);
  const [picking, setPicking] = useState(false);
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [fatal, setFatal] = useState('');
  const [listPage, setListPage] = useState(0);
  const [savingTemplate, setSavingTemplate] = useState<'blank' | 'example' | null>(null);
  const [templatePlatform, setTemplatePlatform] = useState<PlatformId>(DEFAULT_PLATFORM);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [envNotice, setEnvNotice] = useState<EnvCheckReport | null>(null);
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [notesSeenVersion, setNotesSeenVersion] = useState(() => {
    try {
      return localStorage.getItem('goods-update-notes-seen') || '';
    } catch {
      return '';
    }
  });
  const hasNewUpdate = !!updateState?.release;
  const showUpdates = () => {
    setUpdatesOpen(true);
    if (data.version) {
      setNotesSeenVersion(data.version);
      try {
        localStorage.setItem('goods-update-notes-seen', data.version);
      } catch {
        /* Optional local read state. */
      }
    }
  };
  const [exportingId, setExportingId] = useState('');
  const [updatingPlatformId, setUpdatingPlatformId] = useState('');
  const [copiedCode, setCopiedCode] = useState('');
  const [previewProduct, setPreviewProduct] = useState<Product | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [platformMenu, setPlatformMenu] = useState<{
    product: Product;
    current: PlatformId;
    top: number;
    left: number;
  } | null>(null);
  const [shareMode, setShareMode] = useState(false);
  const [shareIds, setShareIds] = useState(new Set<string>());
  const [deleteTarget, setDeleteTarget] = useState<Product[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (!window.desktop) return;
    let alive = true;
    const off = window.desktop.onUpdateChanged((state) => {
      if (alive) setUpdateState(state);
    });
    void window.desktop
      .updateState()
      .then((state) => {
        if (alive) setUpdateState(state);
      })
      .catch(() => {});
    return () => {
      alive = false;
      off();
    };
  }, []);
  const [progressIds, setProgressIds] = useState(savedProgressIds);
  const [progressOpen, setProgressOpen] = useState(false);
  const restoredProgress = useRef(false);
  const latestUpdates = useRef(new Map<string, TaskUpdate>());
  const browserCheck = useRef<Promise<BrowserConnectionStatus> | null>(null);
  const checkBrowser = async (showMissing = false, silent = false) => {
    if (!silent) setCheckingBrowser(true);
    const request = browserCheck.current || window.desktop.browserConnection();
    browserCheck.current = request;
    const bitReq = window.desktop.bitbrowserList?.().catch((): BitBrowserListResult => ({
      available: false,
      message: '未检测到本机比特浏览器',
      apiUrl: 'http://127.0.0.1:54345',
      profiles: [],
    }));
    try {
      const [status, bit] = await Promise.all([request, bitReq]);
      setBrowserStatus(status);
      if (bit) setBitStatus(bit);
      // 默认优先使用比特浏览器通道：比特在线时不再弹出旧版扩展安装引导。
      if (showMissing && !bit?.available && status.state !== 'ready') setBrowserSetup(true);
    } catch {
      const bit = await bitReq;
      if (bit) setBitStatus(bit);
      setBrowserStatus({
        state: 'service_unavailable',
        message: '连接检测未完成，请重新检测。',
        httpAddress: 'http://127.0.0.1:10086',
        wsAddress: 'ws://127.0.0.1:10086/ws',
      });
      if (showMissing && !bit?.available) setBrowserSetup(true);
    } finally {
      if (browserCheck.current === request) browserCheck.current = null;
      if (!silent) setCheckingBrowser(false);
    }
  };
  const showBrowserSetup = () => {
    setBrowserSetup(true);
    void checkBrowser();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCopilotOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const acceptWorkspace = (incoming: Workspace) =>
    setData((previous) => mergeWorkspace(previous, incoming, latestUpdates.current));
  const refresh = async () => {
    const workspace = await window.desktop.load();
    acceptWorkspace(workspace);
    return workspace;
  };
  useEffect(() => {
    if (!window.desktop) {
      setFatal('请从电商批量上架助手桌面应用打开，此页面需要本机文件与数据服务。');
      setLoading(false);
      return;
    }
    let alive = true;
    const unsubscribe = window.desktop.onTaskChanged((update) => {
      const last = latestUpdates.current.get(update.id);
      if (last && (last.revision || 0) >= (update.revision || 0)) return;
      latestUpdates.current.set(update.id, update);
      if (
        alive &&
        (update.error?.code === 'browser_unavailable' ||
          update.error?.message.includes('浏览器连接已断开')) &&
        update.error?.message !== last?.error?.message
      )
        void checkBrowser(false);
      if (alive) setData((previous) => applyTaskUpdate(previous, update));
    });
    const unsubWorkspace = window.desktop.onWorkspaceChanged?.((ws) => {
      if (alive) acceptWorkspace(ws);
    });
    void window.desktop
      .load()
      .then((d) => {
        if (alive) acceptWorkspace(d);
      })
      .catch((e) => {
        if (alive) setFatal(e.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    void checkBrowser(false);
    const refreshConnection = () => {
      if (alive && document.visibilityState === 'visible') void checkBrowser(false, true);
    };
    window.addEventListener('focus', refreshConnection);
    const connectionTimer = window.setInterval(refreshConnection, 15000);
    return () => {
      alive = false;
      unsubscribe();
      unsubWorkspace?.();
      window.removeEventListener('focus', refreshConnection);
      window.clearInterval(connectionTimer);
    };
  }, []);
  const running = data.tasks.some(
    (t) => t.status === 'running' || t.agentDiagnosis?.status === 'running',
  );
  const runningShopIds = new Set(
    data.tasks.filter((t) => t.status === 'running').map((t) => t.shopId),
  );
  const canLaunchAnotherShop =
    !running ||
    data.shops.some(
      (s) => s.browserProfile?.provider === 'bitbrowser' && !runningShopIds.has(s.id),
    );
  const progress = batchProgress(data.tasks, progressIds);
  const openProgress = (ids: string[], mergeRunning = false) => {
    const nextIds =
      mergeRunning && running
        ? [
            ...new Set([
              ...progressIds.filter((id) =>
                data.tasks.some((t) => t.id === id && ['running', 'prepared'].includes(t.status)),
              ),
              ...ids,
            ]),
          ]
        : ids;
    setProgressIds(nextIds);
    setProgressOpen(true);
    setPage('products');
    try {
      localStorage.setItem(progressStorage, JSON.stringify(nextIds));
    } catch {
      /* In-memory progress remains available. */
    }
  };
  useEffect(() => {
    if (loading || restoredProgress.current) return;
    restoredProgress.current = true;
    if (progress.active) setProgressOpen(true);
  }, [loading, !!progress.active]);
  // 主进程在「首次安装 / 版本变化」后自动自检，不合格就直接弹出来，别等任务失败。
  useEffect(() => {
    return window.desktop.onEnvNotice((report) => setEnvNotice(report));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5500);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        const inputs = Array.from(
          document.querySelectorAll<HTMLInputElement>('.search input:not(:disabled)'),
        );
        const visibleInput = inputs.find((el) => el.offsetParent !== null);
        if (visibleInput) {
          e.preventDefault();
          visibleInput.focus();
          visibleInput.select();
        }
      } else if (e.key === 'Escape' && previewProduct) {
        setPreviewProduct(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewProduct]);
  useEffect(() => {
    if (!platformMenu) return;
    const close = () => setPlatformMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [platformMenu]);
  useEffect(() => {
    setListPage(0);
  }, [filter, deferred]);
  const { readyCount, visible, pageCount, currentPage, rows, readyRows, chosen } = productList(
    data.products,
    deferred,
    filter,
    listPage,
    selected,
  );
  const checkableRows = shareMode ? rows : readyRows;
  const checkedIds = shareMode ? shareIds : selected;
  const selectionCount = shareMode ? shareIds.size : chosen.length;
  const shareFiles = async () => {
    setExportingId('selection');
    try {
      if (await window.desktop.exportSavedProducts([...shareIds])) {
        setNotice(shareIds.size === 1 ? '含图 Excel 已导出' : '含图 Excel 已打包为 ZIP');
        setShareIds(new Set());
        setShareMode(false);
      }
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setExportingId('');
    }
  };
  const changeProductPlatform = async (product: Product, nextPlatform: PlatformId) => {
    if (updatingPlatformId) return;
    setUpdatingPlatformId(product.id);
    try {
      const formatMap: Record<PlatformId, string> = {
        pdd: '运营模板 v3',
        taobao: TAOBAO_TEMPLATE_FORMAT,
        douyin: DOUYIN_TEMPLATE_FORMAT,
      };
      const boundShop =
        data.shops.find((s) => s.id === product.shopId) ||
        data.shops.find((s) => s.name.trim() === product.expectedShop.trim());
      const mismatchedShop = boundShop && normalizePlatform(boundShop.platform) !== nextPlatform;
      const updated: Product = {
        ...structuredClone(product),
        templateFormat: formatMap[nextPlatform],
        ...(mismatchedShop ? { shopId: undefined, expectedShop: '' } : {}),
      };
      await window.desktop.saveProducts([updated]);
      await refresh();
      setNotice(`已将「${product.title || product.code}」设为${platformMeta(nextPlatform).label}`);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setUpdatingPlatformId('');
    }
  };
  const handleImportResult = (
    result: { products: Product[]; failures: { file: string; reason: string }[] } | null,
  ) => {
    if (!result) return;
    if (result.products.length) setPending(result.products);
    if (result.failures.length) {
      const first = result.failures[0];
      setNotice(
        result.products.length
          ? `${result.failures.length} 份资料未通过，其余已导入。第一份「${first.file}」：${first.reason}`
          : `${result.failures.length} 份资料都未通过。第一份「${first.file}」：${first.reason}`,
      );
    } else {
      const checks = preflightNotice(result.products);
      if (checks) setNotice(checks);
    }
  };
  const importData = async (kind: 'excel' | 'folder') => {
    if (busy) return;
    setBusy(true);
    try {
      handleImportResult(await window.desktop.importData(kind));
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const importDropped = async (files: File[]) => {
    if (busy || !files.length) return;
    setBusy(true);
    try {
      handleImportResult(await window.desktop.importDroppedFiles(files));
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (ids: string[], checked: boolean) => {
    const setChecked = shareMode ? setShareIds : setSelected;
    setChecked((old) => {
      const next = new Set(old);
      for (const id of ids) checked ? next.add(id) : next.delete(id);
      return next;
    });
  };
  const download = async (kind: 'blank' | 'example') => {
    if (savingTemplate) return;
    setSavingTemplate(kind);
    try {
      if (await window.desktop.downloadTemplate(kind, templatePlatform))
        setNotice(
          `${platformMeta(templatePlatform).label}${
            kind === 'example'
              ? '填写示例已保存，内含示例数据和图片，供填写时参考'
              : '空白 Excel 模板已保存，填写后可从“上传 Excel”导入'
          }`,
        );
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setSavingTemplate(null);
    }
  };
  const downloadButtons = (
    <div className="template-actions">
      <div className="template-platform" role="group" aria-label="模板平台">
        {PLATFORM_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            className={templatePlatform === id ? 'active' : undefined}
            aria-pressed={templatePlatform === id}
            disabled={!platformMeta(id).enabled}
            title={!platformMeta(id).enabled ? `${platformMeta(id).label}暂未开放` : undefined}
            onClick={() => setTemplatePlatform(id)}
          >
            {platformMeta(id).label}
            {!platformMeta(id).enabled ? '（暂未开放）' : ''}
          </button>
        ))}
      </div>
      <div className="button-group">
        <button
          className="button primary"
          disabled={!!savingTemplate || loading || !!fatal}
          aria-busy={savingTemplate === 'blank'}
          onClick={() => download('blank')}
        >
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
          {savingTemplate === 'blank' ? '正在保存模板…' : '下载 Excel 模板'}
        </button>
        <button
          className="button"
          disabled={!!savingTemplate || loading || !!fatal}
          aria-busy={savingTemplate === 'example'}
          onClick={() => download('example')}
        >
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
          {savingTemplate === 'example' ? '正在保存示例…' : '下载填写示例'}
        </button>
      </div>
    </div>
  );
  const startProducts = async (selections: ShopPickerSelection[]) => {
    try {
      const productIds = chosen.map((p) => p.id);
      const allTaskIds: string[] = [];
      let latestWorkspace = data;
      for (const item of selections) {
        const prepared = await window.desktop.prepareTasks({
          shopId: item.shopId,
          productIds,
          listingRule: item.listingRule,
        });
        latestWorkspace = prepared.workspace;
        allTaskIds.push(...prepared.taskIds);
      }
      acceptWorkspace(latestWorkspace);
      setPicking(false);
      setSelected(new Set());
      openProgress(allTaskIds, true);
      try {
        acceptWorkspace(await window.desktop.runTasks(allTaskIds));
        setNotice(
          selections.length > 1
            ? `已并发启动 ${selections.length} 家店铺填写商品并保存草稿`
            : '已开始在已连接浏览器填写商品并保存草稿',
        );
      } catch (e) {
        setNotice((e as Error).message);
        if ((e as Error).message.includes('浏览器连接未就绪')) await checkBrowser(true);
      }
    } catch (e) {
      if ((e as Error).message.includes('浏览器连接未就绪')) await checkBrowser(true);
      throw e;
    }
  };
  const confirmDeleteProducts = async () => {
    if (!deleteTarget?.length || deleting) return;
    const ids = deleteTarget.map((p) => p.id);
    const idSet = new Set(ids);
    setDeleting(true);
    setDeleteError('');
    try {
      const ws = await window.desktop.removeProducts(ids);
      acceptWorkspace(ws);
      setSelected((cur) => {
        const next = new Set(cur);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setShareIds((cur) => {
        const next = new Set(cur);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      if (previewProduct && idSet.has(previewProduct.id)) setPreviewProduct(null);
      if (platformMenu && idSet.has(platformMenu.product.id)) setPlatformMenu(null);
      setDeleteTarget(null);
      setNotice(
        ids.length === 1
          ? `已删除商品「${deleteTarget[0].title || deleteTarget[0].code}」`
          : `已删除 ${ids.length} 件商品资料`,
      );
    } catch (e) {
      setDeleteError((e as Error).message || '删除失败，请重试');
    } finally {
      setDeleting(false);
    }
  };
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <rect x="2.5" y="2.5" width="6.5" height="6.5" rx="1.6" fill="currentColor" />
              <rect
                x="11"
                y="2.5"
                width="6.5"
                height="6.5"
                rx="1.6"
                fill="currentColor"
                opacity="0.55"
              />
              <rect
                x="2.5"
                y="11"
                width="6.5"
                height="6.5"
                rx="1.6"
                fill="currentColor"
                opacity="0.55"
              />
              <rect x="11" y="11" width="6.5" height="6.5" rx="1.6" fill="currentColor" />
            </svg>
          </span>
          <div>
            <strong>电商批量上架助手</strong>
            <span>多店商品工作台</span>
          </div>
        </div>
        <div className="sidebar-scroll">
          <nav aria-label="主导航">
            {(
              [
                {
                  title: '商品',
                  items: [
                    { id: 'products', Icon: Boxes },
                    { id: 'ai-image', Icon: Sparkles },
                    { id: 'collection', Icon: Download },
                  ],
                },
                {
                  title: '店铺与执行',
                  items: [
                    { id: 'shops', Icon: Store },
                    { id: 'browsers', Icon: Globe },
                    { id: 'tasks', Icon: ClipboardList },
                  ],
                },
                {
                  title: '系统',
                  items: [{ id: 'settings', Icon: SettingsIcon }],
                },
              ] as const
            ).map((group) => (
              <div className="nav-group" key={group.title}>
                <div className="nav-group-title">{group.title}</div>
                {group.items.map(({ id, Icon }) => {
                  const isActive = page === id || (id === 'settings' && page === 'sandbox');
                  return (
                    <button
                      key={id}
                      className={`nav-item ${isActive ? 'active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => setPage(id)}
                    >
                      <Icon size={16} strokeWidth={1.65} />
                      <span>{pages[id]}</span>
                      {id === 'products' && data.products.length ? (
                        <span className="nav-count">{data.products.length}</span>
                      ) : null}
                      {id === 'settings' && hasNewUpdate ? (
                        <span className="nav-count update">新版本</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>
        <div className="sidebar-foot">
          {(() => {
            const bitReady = !!bitStatus?.available;
            const chromeCount = (bitStatus?.profiles || []).filter((p) => p.cdpSupported).length;
            const extReady = browserStatus?.state === 'ready';
            const anyReady = bitReady || extReady;
            return (
              <button
                type="button"
                className="sidebar-local"
                onClick={() => {
                  setPage('browsers');
                  void checkBrowser(false);
                }}
                title="点击打开比特浏览器管理与窗口绑定"
              >
                <div className="local-status">
                  <span
                    className={`breath ${
                      checkingBrowser
                        ? 'wait'
                        : anyReady
                          ? 'on'
                          : bitStatus || browserStatus
                            ? 'warn'
                            : 'off'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {checkingBrowser
                      ? '检测比特浏览器…'
                      : bitReady
                        ? '比特浏览器已连接'
                        : extReady
                          ? '扩展浏览器已连接'
                          : bitStatus || browserStatus
                            ? '比特浏览器（可选）'
                            : '本机工作空间'}
                  </span>
                  <ChevronRight size={14} strokeWidth={1.75} className="local-chevron" />
                </div>
                <p>
                  {bitReady
                    ? `免扩展直连 · ${chromeCount} 个 Chrome 窗口`
                    : '未启动 · 点击配置免扩展多店并发'}
                </p>
              </button>
            );
          })()}
        </div>
      </aside>
      <div className="shell">
        <header className="topbar">
          <span>
            工作空间 <ChevronRight size={14} strokeWidth={1.75} />{' '}
            {page === 'sandbox' ? (
              <>
                <button
                  type="button"
                  className="breadcrumb-link"
                  onClick={() => setPage('settings')}
                >
                  设置
                </button>{' '}
                <ChevronRight size={14} strokeWidth={1.75} /> <strong>{pages[page]}</strong>
              </>
            ) : (
              <strong>{pages[page]}</strong>
            )}
          </span>
          <div className="topbar-right">
            <button
              type="button"
              className={`topbar-copilot-btn ${copilotOpen ? 'active' : ''}`}
              onClick={() => setCopilotOpen((v) => !v)}
              title="打开 AI 运营助手（排障 / 类目适配 / 导出专属模板）"
            >
              <Sparkles size={14} strokeWidth={1.75} />
              AI 助手
            </button>
            <span className="draft-mode">
              <Archive size={14} strokeWidth={1.75} />
              草稿模式
            </span>
          </div>
        </header>
        <main
          onDragOver={(e) => {
            if (page !== 'products' || busy || loading || !!fatal) return;
            if (e.dataTransfer?.types?.includes('Files')) {
              e.preventDefault();
              if (!dragActive) setDragActive(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
          }}
          onDrop={(e) => {
            if (!dragActive) return;
            e.preventDefault();
            setDragActive(false);
            const dropped = Array.from(e.dataTransfer?.files || []);
            if (page === 'products' && !busy && !loading && !fatal && dropped.length)
              void importDropped(dropped);
          }}
        >
          <div hidden={page !== 'collection'}>
            {!loading && !fatal ? (
              <ShopCollection
                shops={data.shops}
                disabled={running}
                onAdd={() => {
                  setNewShopPlatform('pdd');
                  setShopEditor('new');
                }}
                onLibraryChanged={refresh}
                onOpenLibrary={() => setPage('products')}
                onBrowserSetup={showBrowserSetup}
              />
            ) : null}
          </div>
          <div hidden={page !== 'ai-image'}>
            {!loading && !fatal ? (
              <AiImageStudio
                products={data.products}
                onNotice={setNotice}
                onCommitted={(res, extraCommittedCount) => {
                  acceptWorkspace(res.workspace);
                  const prefix =
                    extraCommittedCount && extraCommittedCount > 1
                      ? `已一次性写入 ${extraCommittedCount} 个平台的商品资料；`
                      : '';
                  if (res.issues.length === 0) {
                    setPendingAutoPickIds([]);
                    setSelected(new Set([res.product.id]));
                    setPicking(true);
                    setNotice(`${prefix}商品「${res.product.code}」校验通过，请选择上架店铺`);
                  } else {
                    setPendingAutoPickIds([res.product.id]);
                    setPending([structuredClone(res.product)]);
                    setNotice(
                      `${prefix}图片与标题已写入「${res.product.code}」，补齐 ${res.issues.length} 项必填项即可自动进入选店上架`,
                    );
                  }
                }}
              />
            ) : null}
          </div>
          {fatal ? (
            <div className="error-message" role="alert">
              {fatal}
            </div>
          ) : null}
          {loading ? (
            <div className="loading">
              <LoaderCircle size={22} className="spin" />
              正在打开本机资料库…
            </div>
          ) : null}
          {page === 'products' ? (
            <>
              <div className="page-heading products-heading">
                <div>
                  <h1>商品资料</h1>
                  <p>导入、核对并保存商品，再按店铺批量保存草稿</p>
                </div>
                <div className="page-actions">
                  <button className="button ghost" onClick={() => setHelp(true)}>
                    <Download size={15} strokeWidth={1.75} />
                    模板下载
                  </button>
                  {data.products.length ? (
                    <>
                      <button
                        className="button"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('folder')}
                      >
                        <FolderOpen size={16} strokeWidth={1.75} />
                        选择文件夹
                      </button>
                      <button
                        className="button primary"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('excel')}
                      >
                        {busy ? (
                          <LoaderCircle size={16} strokeWidth={1.75} className="spin" />
                        ) : (
                          <Upload size={16} strokeWidth={1.75} />
                        )}
                        {busy ? '正在识别…' : '上传 Excel'}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
              {progress.tasks.length ? (
                <section className="execution-banner" aria-label="商品执行进度入口">
                  <div>
                    <strong>
                      {progress.active
                        ? '商品正在执行'
                        : progress.finished
                          ? '本次草稿已保存'
                          : '本次执行需要继续处理'}
                    </strong>
                    <p>
                      {progress.tasks[0].shopName} · 已保存 {progress.completed} /{' '}
                      {progress.tasks.length} 件
                      {progress.active ? ` · ${progress.active.phase || '正在执行'}` : ''}
                    </p>
                  </div>
                  <button className="button" onClick={() => setProgressOpen(true)}>
                    <ClipboardList size={16} strokeWidth={1.75} />
                    查看执行进度
                  </button>
                </section>
              ) : null}
              {!data.products.length ? (
                <div className="products-onboarding">
                  <ol className="steps">
                    {['导入资料', '确认识别结果', '保存商品资料', '选择店铺'].map((step, i) => (
                      <li key={step} className={i === (pending ? 1 : 0) ? 'current' : ''}>
                        <span>{i + 1}</span>
                        {step}
                        {i < 3 ? <div className="step-line" /> : null}
                      </li>
                    ))}
                  </ol>
                  <section
                    className={`import-panel ${busy ? 'busy' : ''}`}
                    aria-label="导入商品资料"
                  >
                    <div className="import-header">
                      <span className="import-symbol">
                        <Upload size={18} strokeWidth={1.75} />
                      </span>
                      <div>
                        <h2>第一件商品，从这里导入</h2>
                        <p>Excel 填商品资料，图片支持内嵌读取，也可在导入后批量补充</p>
                      </div>
                    </div>
                    <div className="import-options">
                      <button
                        className="import-option"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('excel')}
                      >
                        <span className="file-symbol">
                          <FileSpreadsheet size={18} strokeWidth={1.75} />
                        </span>
                        <div>
                          <strong>上传 Excel</strong>
                          <span>读取单规格、多规格 .xlsx 与内嵌图片</span>
                        </div>
                        <ArrowRight size={16} strokeWidth={1.75} />
                      </button>
                      <button
                        className="import-option"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('folder')}
                      >
                        <span className="file-symbol folder">
                          <FolderOpen size={18} strokeWidth={1.75} />
                        </span>
                        <div>
                          <strong>选择文件夹</strong>
                          <span>自动匹配表格、主图和详情图</span>
                        </div>
                        <ArrowRight size={16} strokeWidth={1.75} />
                      </button>
                    </div>
                    <div className="import-bottom">
                      <span>
                        {busy ? (
                          <>
                            <LoaderCircle size={14} className="spin" />
                            正在识别资料，请稍候…
                          </>
                        ) : (
                          '还没有表格？按目标平台下载空白模板或填写示例'
                        )}
                      </span>
                      {downloadButtons}
                    </div>
                  </section>
                </div>
              ) : (
                <section className="library-card" aria-label="已保存商品">
                  <div className="library-toolbar">
                    <div className="filters" aria-label="商品筛选">
                      {[
                        ['all', '全部商品', data.products.length],
                        ['ready', '本机检查通过', readyCount],
                        ['incomplete', '待补充', data.products.length - readyCount],
                      ].map(([key, label, n]) => (
                        <button
                          key={key}
                          aria-pressed={filter === key}
                          className={filter === key ? 'active' : ''}
                          onClick={() => setFilter(String(key))}
                        >
                          {label}
                          <span>{n}</span>
                        </button>
                      ))}
                    </div>
                    <div className="library-toolbar-right">
                      <label className="search">
                        <Search size={16} strokeWidth={1.75} />
                        <input
                          aria-label="搜索商品"
                          placeholder="搜索商品名称或编码"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                        {search ? (
                          <button
                            className="icon-button small"
                            aria-label="清空搜索"
                            onClick={() => setSearch('')}
                          >
                            <X size={14} strokeWidth={1.75} />
                          </button>
                        ) : (
                          <kbd className="kbd-hint" aria-hidden="true">
                            Ctrl K
                          </kbd>
                        )}
                      </label>
                      <button
                        className={`button${shareMode ? ' active-toggle' : ''}`}
                        disabled={!!exportingId || !data.products.length}
                        aria-pressed={shareMode}
                        onClick={() => {
                          setShareMode(!shareMode);
                          setShareIds(new Set());
                        }}
                      >
                        <Download size={16} strokeWidth={1.75} />
                        {shareMode ? '退出批量导出' : '批量导出资料'}
                      </button>
                    </div>
                  </div>
                  {shareMode ? (
                    <div className="library-mode-bar">
                      批量导出模式：勾选要分享的商品（可跨页，最多 50 件），单件导出含图
                      Excel，多件打包为 ZIP
                    </div>
                  ) : null}
                  {rows.length ? (
                    <div className="table-scroll library-table-wrap">
                      <table className="products-table">
                        <thead>
                          <tr>
                            <th className="check-cell">
                              <input
                                type="checkbox"
                                aria-label={
                                  shareMode ? '选择本页要导出的商品' : '选择本页本机检查通过的商品'
                                }
                                checked={
                                  checkableRows.length > 0 &&
                                  checkableRows.every((p) => checkedIds.has(p.id))
                                }
                                disabled={!checkableRows.length || (shareMode && !!exportingId)}
                                onChange={(e) =>
                                  toggle(
                                    checkableRows.map((p) => p.id),
                                    e.target.checked,
                                  )
                                }
                              />
                            </th>
                            <th>商品信息</th>
                            <th>价格与规格</th>
                            <th>资料状态</th>
                            <th className="align-right">操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((p) => {
                            const shopFor =
                              data.shops.find((s) => s.id === p.shopId) ||
                              data.shops.find((s) => s.name.trim() === p.expectedShop.trim());
                            const target: PlatformId = shopFor
                              ? normalizePlatform(shopFor.platform)
                              : isDouyinProduct(p)
                                ? 'douyin'
                                : isTaobaoProduct(p)
                                  ? 'taobao'
                                  : 'pdd';
                            const issues = problems(p, target);
                            const missingImages = missingSkuImages(p, target).length;
                            const platform = platformMeta(target);
                            const enabled = platform.enabled;
                            const image = p.images[p.main[0]];
                            const lastUploadTask = data.tasks
                              .filter(
                                (t) =>
                                  t.shopName &&
                                  (t.productSnapshot?.id === p.id || (p.code && t.code === p.code)),
                              )
                              .sort(
                                (a, b) =>
                                  new Date(b.time || 0).getTime() - new Date(a.time || 0).getTime(),
                              )[0];
                            const isChecked =
                              checkedIds.has(p.id) && (shareMode || (!issues.length && enabled));
                            return (
                              <tr key={p.id} className={isChecked ? 'selected' : undefined}>
                                <td className="check-cell">
                                  <input
                                    type="checkbox"
                                    aria-label={`选择 ${p.title || p.code}`}
                                    checked={isChecked}
                                    disabled={
                                      shareMode ? !!exportingId : !!issues.length || !enabled
                                    }
                                    onChange={(e) => toggle([p.id], e.target.checked)}
                                  />
                                </td>
                                <td>
                                  <div className="product-info">
                                    {image ? (
                                      <button
                                        type="button"
                                        className="product-thumb-btn"
                                        title="点击查看大图"
                                        aria-label={`查看大图 ${p.title || p.code}`}
                                        onClick={() => setPreviewProduct(p)}
                                      >
                                        <img src={image.url} alt={p.title} width={48} height={48} />
                                      </button>
                                    ) : (
                                      <span className="product-placeholder">
                                        <Boxes size={18} strokeWidth={1.5} />
                                      </span>
                                    )}
                                    <div className="product-meta">
                                      <strong>{p.title || '商品标题待补充'}</strong>
                                      <div className="product-sub">
                                        <button
                                          type="button"
                                          className="product-code-btn"
                                          title="点击复制商品编码"
                                          onClick={async () => {
                                            try {
                                              await navigator.clipboard.writeText(p.code);
                                              setCopiedCode(p.id);
                                              setTimeout(() => setCopiedCode(''), 1400);
                                            } catch {}
                                          }}
                                        >
                                          {copiedCode === p.id ? '已复制' : p.code}
                                        </button>
                                        <button
                                          type="button"
                                          className={`platform-chip-btn platform-${target}`}
                                          aria-label={`设置 ${p.title || p.code} 的目标平台`}
                                          aria-haspopup="menu"
                                          aria-expanded={platformMenu?.product.id === p.id}
                                          title="点击设置目标平台"
                                          disabled={updatingPlatformId === p.id || running}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const rect = e.currentTarget.getBoundingClientRect();
                                            setPlatformMenu((prev) =>
                                              prev?.product.id === p.id
                                                ? null
                                                : {
                                                    product: p,
                                                    current: target,
                                                    top: rect.bottom + 6,
                                                    left: rect.left,
                                                  },
                                            );
                                          }}
                                        >
                                          {platform.label}
                                        </button>
                                        {lastUploadTask?.shopName ? (
                                          <span
                                            className="product-last-shop"
                                            title={`最近一次上传店铺：${lastUploadTask.shopName}`}
                                          >
                                            最近上传：{lastUploadTask.shopName}
                                          </span>
                                        ) : null}
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td>
                                  <div className="price">
                                    <strong>{lowestPrice(p)}</strong>
                                    <span>{p.skus.length} 个规格</span>
                                  </div>
                                </td>
                                <td>
                                  {enabled ? (
                                    <Status
                                      complete={!issues.length && !missingImages}
                                      note={
                                        !issues.length && missingImages ? '规格图待确认' : undefined
                                      }
                                    />
                                  ) : (
                                    <span className="status neutral">{platform.label}暂未开放</span>
                                  )}
                                  <span className="cell-detail">
                                    {issues.length
                                      ? `${issues.length} 项待处理`
                                      : `${p.main.length} 张主图 · ${p.detail.length} 张详情图`}
                                  </span>
                                </td>
                                <td className="align-right">
                                  <div className="row-actions">
                                    <button
                                      className="button row-action-btn"
                                      onClick={() => setPending([structuredClone(p)])}
                                    >
                                      编辑资料
                                    </button>
                                    <button
                                      className="text-button row-export-btn"
                                      disabled={!!exportingId}
                                      title="导出含图 Excel"
                                      onClick={async () => {
                                        setExportingId(p.id);
                                        try {
                                          if (await window.desktop.exportProduct(p))
                                            setNotice(
                                              '含图 Excel 已导出，可直接发给同事或导入其他电脑',
                                            );
                                        } catch (e) {
                                          setNotice((e as Error).message);
                                        } finally {
                                          setExportingId('');
                                        }
                                      }}
                                    >
                                      {exportingId === p.id ? '导出中…' : '导出'}
                                    </button>
                                    <button
                                      type="button"
                                      className="text-button danger-link"
                                      disabled={deleting || exportingId === p.id}
                                      title="删除此商品资料"
                                      onClick={() => {
                                        setDeleteError('');
                                        setDeleteTarget([p]);
                                      }}
                                    >
                                      删除
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="empty">
                      <span className="empty-symbol">
                        <Inbox size={28} strokeWidth={1.5} />
                      </span>
                      <h3>没有匹配的商品</h3>
                      <p>调整搜索关键词或筛选条件，查看已保存资料</p>
                    </div>
                  )}
                  {pageCount > 1 ? (
                    <div className="library-foot">
                      <span className="library-foot-meta">共 {visible.length} 件商品</span>
                      <div className="pagination">
                        <span>
                          第 {currentPage + 1} / {pageCount} 页
                        </span>
                        <button
                          className="icon-button"
                          aria-label="上一页"
                          disabled={!currentPage}
                          onClick={() => setListPage((p) => p - 1)}
                        >
                          <ChevronLeft size={16} strokeWidth={1.75} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label="下一页"
                          disabled={currentPage === pageCount - 1}
                          onClick={() => setListPage((p) => p + 1)}
                        >
                          <ChevronRight size={16} strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  ) : null}
                </section>
              )}
              {selectionCount > 0 || shareMode ? (
                <div className={`batch-bar${selectionCount ? ' active' : ''}`}>
                  <div>
                    <strong>已选择 {selectionCount} 件商品</strong>
                    <span>
                      {shareMode
                        ? '一次最多 50 件，单件保存为含图 Excel，多件保存为 ZIP'
                        : '选择目标店铺，在已连接浏览器填写并保存草稿'}
                    </span>
                  </div>
                  <div className="batch-bar-actions">
                    {selectionCount > 0 ? (
                      <button
                        className="button"
                        onClick={() =>
                          shareMode ? setShareIds(new Set()) : setSelected(new Set())
                        }
                      >
                        清空选择
                      </button>
                    ) : null}
                    {!shareMode && selectionCount > 0 ? (
                      <button
                        type="button"
                        className="button batch-danger"
                        disabled={deleting}
                        onClick={() => {
                          const targets = data.products.filter((p) => selected.has(p.id));
                          if (targets.length) {
                            setDeleteError('');
                            setDeleteTarget(targets);
                          }
                        }}
                      >
                        <Trash2 size={15} strokeWidth={1.75} />
                        删除所选
                      </button>
                    ) : null}
                    {shareMode ? (
                      <button
                        className="button primary"
                        disabled={!shareIds.size || shareIds.size > 50 || !!exportingId}
                        onClick={() => void shareFiles()}
                      >
                        <Download size={16} strokeWidth={1.75} />
                        {exportingId === 'selection' ? '正在导出…' : '导出所选资料'}
                      </button>
                    ) : (
                      <button
                        className="button primary"
                        disabled={!chosen.length || !canLaunchAnotherShop}
                        onClick={() => setPicking(true)}
                      >
                        <Store size={16} strokeWidth={1.75} />
                        {running && canLaunchAnotherShop ? '再选店铺并发上新' : '选择店铺'}
                      </button>
                    )}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
          {page === 'settings' ? (
            <Settings
              shops={data.shops}
              bitStatus={bitStatus}
              browserStatus={browserStatus}
              checkingBrowser={checkingBrowser}
              version={data.version}
              updateState={updateState}
              encryptionAvailable={data.encryptionAvailable}
              onCheckBrowser={() => void checkBrowser(false)}
              onManageBrowsers={() => setPage('browsers')}
              onBrowserSetup={showBrowserSetup}
              onAgentSettings={() => setAgentSettings(true)}
              onAiImageSettings={() => setAiImageSettingsOpen(true)}
              onOpenDiagnostic={(ctx) => setDiagnosticCtx(ctx || {})}
              onUpdates={showUpdates}
              onOpenSandbox={() => setPage('sandbox')}
              onDataFolder={() => {
                if (window.desktop)
                  void window.desktop
                    .showDataFolder()
                    .catch((e) => setNotice((e as Error).message));
              }}
            />
          ) : null}
          {page === 'sandbox' ? (
            <SandboxTest shops={data.shops} onBack={() => setPage('settings')} />
          ) : null}
          {page === 'shops' ? (
            <ShopManagement
              shops={data.shops}
              selectedId={activeShopId}
              bitStatus={bitStatus}
              onSelect={setActiveShopId}
              onAdd={(platform) => {
                setNewShopPlatform(platform);
                setShopEditor('new');
              }}
              onEdit={setShopEditor}
              onLogin={setLoginShop}
              onManageBrowsers={() => setPage('browsers')}
              onBindBrowser={(shop) => {
                setQuickBindShop(shop);
                void checkBrowser(false);
              }}
              onOpenBrowser={async (shop) => {
                if (shop.browserProfile?.provider !== 'bitbrowser') return;
                try {
                  await window.desktop.bitbrowserOpen(
                    shop.browserProfile.profileId,
                    shop.browserProfile.apiUrl,
                  );
                  setNotice(
                    `已打开「${shop.name}」对应的比特窗口${shop.browserProfile.profileSeq ? ` #${shop.browserProfile.profileSeq}` : ''}`,
                  );
                  void checkBrowser(false, true);
                } catch (err) {
                  setNotice((err as Error).message || '打开比特浏览器窗口失败');
                }
              }}
              onRemove={async (shop) => {
                const next = await window.desktop.removeShop(shop.id);
                acceptWorkspace(next);
                // 删的正好是当前选中的店：挪到还剩下的第一家，别停在已删除的记录上。
                if (shop.id === activeShopId) setActiveShopId(next.shops[0]?.id ?? '');
                setNotice(`已删除店铺「${shop.name}」`);
              }}
              onWorkspaceUpdated={acceptWorkspace}
              onNotice={setNotice}
              disabled={!!fatal || loading || running}
            />
          ) : null}
          {page === 'browsers' ? (
            <BitBrowserManager
              shops={data.shops}
              bitStatus={bitStatus}
              checking={checkingBrowser}
              disabled={!!fatal || loading || running}
              onRefresh={() => checkBrowser(false)}
              onBitStatusChanged={setBitStatus}
              onBindShopBrowser={async (shop: Shop, profile: ShopBrowserProfile | null) => {
                const next = await window.desktop.bindShopBrowser({
                  shopId: shop.id,
                  browserProfile: profile,
                });
                acceptWorkspace(next);
              }}
              onAddShop={(platform) => {
                setNewShopPlatform(platform);
                setShopEditor('new');
              }}
              onNotice={setNotice}
            />
          ) : null}
          {page === 'tasks' ? (
            <>
              <div className="page-heading">
                <div>
                  <h1>执行记录</h1>
                  <p>查看历史结果、失败原因和处理过程，历史记录不影响重新执行</p>
                </div>
                <span className="count-pill">
                  {data.tasks.filter((t) => !t.clearedAt && taskIsHistory(t)).length} 条记录
                </span>
              </div>
              {data.tasks.length ? (
                <TaskRecords
                  data={data}
                  onWorkspace={acceptWorkspace}
                  onNotice={setNotice}
                  onOpenProgress={(id) =>
                    openProgress(progressIds.includes(id) ? progressIds : [id])
                  }
                />
              ) : (
                <div className="empty page-empty">
                  <span className="empty-symbol">
                    <ClipboardList size={28} strokeWidth={1.5} />
                  </span>
                  <h3>还没有执行记录</h3>
                  <p>保存商品资料、选择店铺后，历史结果会显示在这里</p>
                  <button className="text-button" onClick={() => setPage('products')}>
                    去导入商品 <ArrowRight size={14} strokeWidth={1.75} />
                  </button>
                </div>
              )}
            </>
          ) : null}
        </main>
        <footer className="statusbar">
          <span>
            <HardDrive size={14} strokeWidth={1.75} />
            本机资料库 <span className="status-divider">·</span> 桌面版 {data.version}
          </span>
          <span>
            {data.tasks.some((t) => t.agentDiagnosis?.status === 'running')
              ? 'Agent 正在处理页面异常'
              : running
                ? '已连接浏览器执行中'
                : (() => {
                    const labels = [
                      ...new Set(
                        data.shops
                          .filter(
                            (shop) =>
                              platformMeta(shop.platform).enabled &&
                              platformMeta(shop.platform).draftPublishing,
                          )
                          .map((shop) => platformMeta(shop.platform).label),
                      ),
                    ];
                    return labels.length
                      ? `保存到${labels.join('、')}后台草稿箱`
                      : '支持拼多多、淘宝、抖店后台草稿';
                  })()}
          </span>
        </footer>
      </div>
      <AiCopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        onOpenAgentSettings={() => setAgentSettings(true)}
        onOpenDiagnostic={(ctx) => setDiagnosticCtx(ctx)}
        onRetryTask={async (taskId) => {
          const next = await window.desktop.restartTask(taskId);
          setData(next);
          setPage('tasks');
        }}
        onCreateAndStartDraft={async (input) => {
          const res = await window.desktop.copilotCreateAndStartTask(input);
          setData(res.workspace);
          setPage('tasks');
        }}
        onNotice={setNotice}
      />
      {loginShop ? (
        <ShopLogin
          shop={loginShop}
          onClose={() => setLoginShop(null)}
          onEdit={() => {
            setShopEditor(loginShop);
            setLoginShop(null);
          }}
          onBrowserSetup={showBrowserSetup}
          onVerified={() => void refresh()}
        />
      ) : null}
      {agentSettings ? <AgentSettings onClose={() => setAgentSettings(false)} /> : null}
      {diagnosticCtx ? (
        <DiagnosticReportModal
          taskId={diagnosticCtx.taskId}
          platform={diagnosticCtx.platform}
          categoryPath={diagnosticCtx.categoryPath}
          onClose={() => setDiagnosticCtx(null)}
        />
      ) : null}
      {aiImageSettingsOpen ? (
        <AiImageProviderModal onClose={() => setAiImageSettingsOpen(false)} />
      ) : null}
      {envNotice ? (
        <EnvCheckDialog
          report={envNotice}
          onClose={() => setEnvNotice(null)}
          onBrowserSetup={() => {
            setEnvNotice(null);
            showBrowserSetup();
          }}
        />
      ) : null}
      {notice ? (
        <div className="toast" role="status">
          <CircleHelp size={16} />
          <span>{notice}</span>
          <button aria-label="关闭提示" className="icon-button small" onClick={() => setNotice('')}>
            <X size={14} />
          </button>
        </div>
      ) : null}
      {pending ? (
        <Recognition
          initial={pending}
          existing={data.products}
          shops={data.shops}
          onClose={() => {
            setPending(null);
            setPendingAutoPickIds([]);
          }}
          onSaved={async () => {
            const latest = await window.desktop.load();
            acceptWorkspace(latest);
            setPending(null);
            const autoIds = pendingAutoPickIds;
            setPendingAutoPickIds([]);
            const readyAutoIds = autoIds.filter((id) => {
              const p = latest.products.find((item) => item.id === id);
              return p && problems(p).length === 0;
            });
            setPage('products');
            if (readyAutoIds.length) {
              setSelected(new Set(readyAutoIds));
              setPicking(true);
              setNotice('商品资料已补齐并保存，请选择目标店铺并发上架');
            } else {
              setNotice('商品资料已保存');
            }
          }}
        />
      ) : null}
      {shopEditor ? (
        <ShopEditor
          initial={shopEditor === 'new' ? undefined : shopEditor}
          shops={data.shops}
          platform={shopEditor === 'new' ? newShopPlatform : undefined}
          encryptionAvailable={data.encryptionAvailable}
          onClose={() => setShopEditor(null)}
          onSaved={async (shopId) => {
            await refresh();
            setActiveShopId(shopId);
            setNotice('店铺登录信息已保存');
          }}
        />
      ) : null}
      {quickBindShop ? (
        <BitBrowserPickerModal
          title={`为「${quickBindShop.name}」选择浏览器编号`}
          shopName={quickBindShop.name}
          shopAccount={quickBindShop.account}
          platform={normalizePlatform(quickBindShop.platform)}
          currentProfileId={
            quickBindShop.browserProfile?.provider === 'bitbrowser'
              ? quickBindShop.browserProfile.profileId
              : undefined
          }
          shops={data.shops}
          excludeShopId={quickBindShop.id}
          profiles={bitStatus?.profiles || []}
          available={Boolean(bitStatus?.available)}
          loading={checkingBrowser}
          errorMessage={bitStatus?.message}
          onRefresh={() => checkBrowser(false)}
          onConfirm={async (profile) => {
            const next = await window.desktop.bindShopBrowser({
              shopId: quickBindShop.id,
              browserProfile: {
                provider: 'bitbrowser',
                profileId: profile.id,
                profileSeq: profile.seq,
                profileName: profile.name,
              },
            });
            acceptWorkspace(next);
            setNotice(
              `已将「${quickBindShop.name}」绑定到 Bit #${profile.seq}（${profile.name || '未命名窗口'}）`,
            );
            setQuickBindShop(null);
          }}
          onClose={() => setQuickBindShop(null)}
        />
      ) : null}
      {picking ? (
        <ShopPicker
          shops={data.shops}
          count={chosen.length}
          encryptionAvailable={data.encryptionAvailable}
          onShopSaved={async (shopId) => {
            await refresh();
            setActiveShopId(shopId);
            setNotice('店铺已保存并选中');
          }}
          onClose={() => setPicking(false)}
          onPrepared={startProducts}
        />
      ) : null}
      {progressOpen ? (
        <TaskProgress
          data={data}
          ids={progressIds}
          onClose={() => setProgressOpen(false)}
          onWorkspace={acceptWorkspace}
          onNotice={setNotice}
          onEditProduct={(p) => {
            setProgressOpen(false);
            setPending([structuredClone(p)]);
          }}
          onConfigureAgent={() => {
            setProgressOpen(false);
            setAgentSettings(true);
          }}
          onBrowserSetup={showBrowserSetup}
        />
      ) : null}
      {browserSetup ? (
        <BrowserSetup
          status={browserStatus}
          checking={checkingBrowser}
          onCheck={() => checkBrowser()}
          onClose={() => setBrowserSetup(false)}
        />
      ) : null}
      {updatesOpen ? (
        <AppUpdates
          state={updateState}
          onState={setUpdateState}
          onClose={() => setUpdatesOpen(false)}
        />
      ) : null}
      {help ? <TemplateDownload onClose={() => setHelp(false)} actions={downloadButtons} /> : null}
      {dragActive ? (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-card">
            <Upload size={26} strokeWidth={1.65} />
            <strong>松开鼠标直接导入商品资料</strong>
            <span>支持拖入单份/多份 .xlsx 表格，或整个商品资料文件夹</span>
          </div>
        </div>
      ) : null}
      {previewProduct ? (
        <div
          className="product-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="商品大图预览"
          onClick={() => setPreviewProduct(null)}
        >
          <div className="product-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="icon-button product-lightbox-close"
              aria-label="关闭大图预览"
              onClick={() => setPreviewProduct(null)}
            >
              <X size={16} strokeWidth={1.75} />
            </button>
            <div className="product-lightbox-media">
              {previewProduct.images[previewProduct.main[0]] ? (
                <img
                  src={previewProduct.images[previewProduct.main[0]].url}
                  alt={previewProduct.title}
                />
              ) : null}
            </div>
            <div className="product-lightbox-foot">
              <div className="product-lightbox-info">
                <strong>{previewProduct.title || '商品标题待补充'}</strong>
                <span>
                  <code>{previewProduct.code}</code> · {lowestPrice(previewProduct)} ·{' '}
                  {previewProduct.skus.length} 个规格 · {previewProduct.main.length} 张主图
                </span>
              </div>
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  const targetProd = previewProduct;
                  setPreviewProduct(null);
                  setPending([structuredClone(targetProd)]);
                }}
              >
                编辑资料
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {platformMenu ? (
        <div
          className="platform-popover"
          role="menu"
          aria-label="选择目标平台"
          style={{ top: platformMenu.top, left: platformMenu.left }}
          onClick={(e) => e.stopPropagation()}
        >
          {PLATFORM_ORDER.map((id) => {
            const active = platformMenu.current === id;
            return (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`platform-popover-item${active ? ' active' : ''}`}
                onClick={() => {
                  const targetProduct = platformMenu.product;
                  setPlatformMenu(null);
                  if (id !== platformMenu.current) void changeProductPlatform(targetProduct, id);
                }}
              >
                <span className={`platform-dot platform-${id}`} aria-hidden="true" />
                <span>{platformMeta(id).label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {deleteTarget?.length ? (
        <Modal
          title={
            deleteTarget.length === 1 ? '删除商品资料' : `删除 ${deleteTarget.length} 件商品资料`
          }
          subtitle="此操作仅移除本机商品库记录，不影响商家后台草稿与历史执行记录"
          role="alertdialog"
          busy={deleting}
          onClose={() => {
            if (!deleting) {
              setDeleteTarget(null);
              setDeleteError('');
            }
          }}
          footer={
            <>
              <span className="footer-note">删除后不可撤销，历史执行记录会保留</span>
              <div className="button-group">
                <button
                  type="button"
                  className="button"
                  disabled={deleting}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteError('');
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button danger-primary"
                  disabled={deleting}
                  onClick={() => void confirmDeleteProducts()}
                >
                  <Trash2 size={14} strokeWidth={1.75} />
                  {deleting ? '正在删除…' : '确认删除'}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body confirm-delete-body">
            <div className="confirm-delete-banner">
              <span className="confirm-delete-icon" aria-hidden="true">
                <Trash2 size={18} strokeWidth={1.75} />
              </span>
              <div>
                {deleteTarget.length === 1 ? (
                  <>
                    <strong>确认删除「{deleteTarget[0].title || '未命名商品'}」？</strong>
                    <p>
                      商品编码 <code>{deleteTarget[0].code}</code>（{deleteTarget[0].skus.length}{' '}
                      个规格）将从本机商品库移除。
                    </p>
                  </>
                ) : (
                  <>
                    <strong>确认删除所选的 {deleteTarget.length} 件商品资料？</strong>
                    <p>
                      包含：
                      {deleteTarget
                        .slice(0, 3)
                        .map((p) => p.title || p.code)
                        .join('、')}
                      {deleteTarget.length > 3 ? ` 等 ${deleteTarget.length} 件商品` : ''}
                      。移除后无法恢复。
                    </p>
                  </>
                )}
              </div>
            </div>
            {deleteError ? <p className="env-check-error">{deleteError}</p> : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
