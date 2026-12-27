import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Coffee,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FlaskConical,
  FolderOpen,
  Globe,
  KeyRound,
  LoaderCircle,
  Plug,
  Radar,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import alipayCoffeeQr from './assets/alipay-coffee.jpg';
import type {
  BitBrowserListResult,
  BrowserConnectionStatus,
  CategoryAdaptationProfile,
  McpStatus,
  PlatformId,
  Shop,
  UpdateState,
} from './types';
import { EnvCheckCard } from './EnvCheck';

const BROWSER_TEXT: Record<BrowserConnectionStatus['state'], string> = {
  ready: '已连接，可以开始执行任务',
  extension_disconnected: '浏览器插件没有连上，点「连接教程」按步骤装一次',
  service_unavailable: '本机的桥接服务没起来，点「重新检测」',
  version_mismatch: '插件与本机服务版本不一致，点「连接教程」看升级步骤',
  unsupported: '当前的浏览器不受支持，请用 Chrome 或 Edge',
};

type Props = {
  shops?: Shop[];
  bitStatus?: BitBrowserListResult | null;
  browserStatus: BrowserConnectionStatus | null;
  checkingBrowser: boolean;
  version: string;
  updateState: UpdateState | null;
  encryptionAvailable: boolean;
  onCheckBrowser: () => void;
  onManageBrowsers?: () => void;
  onBrowserSetup: () => void;
  onAgentSettings: () => void;
  onAiImageSettings?: () => void;
  onOpenDiagnostic?: (ctx?: { platform?: PlatformId; categoryPath?: string }) => void;
  onUpdates: () => void;
  onOpenSandbox: () => void;
  onDataFolder: () => void;
};

export function Settings({
  shops = [],
  bitStatus,
  browserStatus,
  checkingBrowser,
  version,
  updateState,
  encryptionAvailable,
  onCheckBrowser,
  onManageBrowsers,
  onBrowserSetup,
  onAgentSettings,
  onAiImageSettings,
  onOpenDiagnostic,
  onUpdates,
  onOpenSandbox,
  onDataFolder,
}: Props) {
  const ready = browserStatus?.state === 'ready';
  const state = browserStatus?.state;
  const [mcp, setMcp] = useState<McpStatus | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState('');
  const [mcpCopied, setMcpCopied] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const [mcpShowConfig, setMcpShowConfig] = useState(false);
  const [coffeeOpen, setCoffeeOpen] = useState(false);
  const [coffeeQrOpen, setCoffeeQrOpen] = useState(false);
  const [adaptOpen, setAdaptOpen] = useState(false);
  const [adaptProfiles, setAdaptProfiles] = useState<CategoryAdaptationProfile[]>([]);
  const [adaptShopId, setAdaptShopId] = useState('');
  const [adaptCategory, setAdaptCategory] = useState('');
  const [adaptSampleTitle, setAdaptSampleTitle] = useState('');
  const [adaptBusy, setAdaptBusy] = useState(false);
  const [adaptError, setAdaptError] = useState('');
  const [adaptMessage, setAdaptMessage] = useState('');
  const [maxConcurrentShops, setMaxConcurrentShops] = useState<number>(3);
  const [concurrencySaving, setConcurrencySaving] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const promptTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    window.desktop
      ?.mcpStatus?.()
      .then((res) => {
        if (alive && res) setMcp(res);
      })
      .catch(() => {});
    window.desktop
      ?.concurrencyGet?.()
      .then((res) => {
        if (alive && typeof res?.maxConcurrentShops === 'number') {
          setMaxConcurrentShops(res.maxConcurrentShops);
        }
      })
      .catch(() => {});
    window.desktop
      ?.categoryListProfiles?.()
      .then((list) => {
        if (alive && Array.isArray(list)) setAdaptProfiles(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (promptTimerRef.current !== null) window.clearTimeout(promptTimerRef.current);
    };
  }, []);

  const adaptableShops = shops.filter((s) => {
    const pf = s.platform || 'pdd';
    return pf === 'pdd' || pf === 'douyin';
  });
  const selectedAdaptShopId =
    adaptShopId && adaptableShops.some((s) => s.id === adaptShopId)
      ? adaptShopId
      : adaptableShops[0]?.id || '';

  const handleProbeAndAdaptCategory = async () => {
    if (adaptBusy) return;
    if (!selectedAdaptShopId) {
      setAdaptError('请先在「店铺管理」添加一个已登录的拼多多或抖店店铺');
      return;
    }
    if (!adaptCategory.trim()) {
      setAdaptError('请输入要适配的目标类目名称（如：男装 T恤 / 家居百货）');
      return;
    }
    setAdaptBusy(true);
    setAdaptError('');
    setAdaptMessage('');
    try {
      const res = await window.desktop.categoryProbeAndAdapt({
        shopId: selectedAdaptShopId,
        category: adaptCategory.trim(),
        sampleTitle: adaptSampleTitle.trim() || undefined,
        useAgent: true,
      });
      const list = await window.desktop.categoryListProfiles();
      setAdaptProfiles(list);
      setAdaptMessage(
        `已完成「${res.profile.categoryPath}」适配（共 ${res.profile.properties.length} 项类目属性，Agent 自动补齐 ${res.mappedCount} 项），现在可一键导出该店专属标准 Excel！`,
      );
    } catch (e) {
      setAdaptError((e as Error).message);
    } finally {
      setAdaptBusy(false);
    }
  };

  const handleExportAdaptedTemplate = async (profileId: string) => {
    setAdaptError('');
    setAdaptMessage('');
    try {
      const res = await window.desktop.categoryExportTemplate(profileId);
      if (!res.canceled) {
        setAdaptMessage(`专属标准 Excel 模板已导出至：${res.filePath || '下载目录'}`);
      }
    } catch (e) {
      setAdaptError((e as Error).message);
    }
  };

  const handleDeleteAdaptedProfile = async (profileId: string) => {
    try {
      const next = await window.desktop.categoryDeleteProfile(profileId);
      setAdaptProfiles(next);
    } catch (e) {
      setAdaptError((e as Error).message);
    }
  };

  const updateConcurrency = async (next: number) => {
    if (!window.desktop?.concurrencySet || concurrencySaving) return;
    setConcurrencySaving(true);
    try {
      const saved = await window.desktop.concurrencySet(next);
      setMaxConcurrentShops(saved.maxConcurrentShops);
    } finally {
      setConcurrencySaving(false);
    }
  };

  const toggleMcp = async () => {
    if (!window.desktop?.mcpUpdate || mcpBusy) return;
    setMcpBusy(true);
    setMcpError('');
    try {
      const next = await window.desktop.mcpUpdate({ enabled: !(mcp?.enabled ?? false) });
      setMcp(next);
    } catch (error) {
      setMcpError(error instanceof Error ? error.message : '切换 MCP 通道失败，请重试');
    } finally {
      setMcpBusy(false);
    }
  };

  const rotateMcpToken = async () => {
    if (!window.desktop?.mcpUpdate || mcpBusy) return;
    setMcpBusy(true);
    setMcpError('');
    try {
      const next = await window.desktop.mcpUpdate({ rotateToken: true });
      setMcp(next);
    } catch (error) {
      setMcpError(error instanceof Error ? error.message : '重置密钥失败，请重试');
    } finally {
      setMcpBusy(false);
    }
  };

  const mcpConfigJson = mcp
    ? JSON.stringify(
        {
          mcpServers: {
            'goods-workspace': {
              url: mcp.url,
              headers: {
                Authorization: `Bearer ${mcp.token}`,
              },
            },
          },
        },
        null,
        2,
      )
    : '';

  const copyMcpConfig = async () => {
    if (!mcp) return;
    try {
      if (window.desktop?.mcpCopyConfig) {
        await window.desktop.mcpCopyConfig();
      } else {
        await navigator.clipboard.writeText(mcpConfigJson);
      }
      setMcpCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setMcpCopied(false), 1800);
    } catch {
      setMcpShowConfig(true);
    }
  };

  const copyMcpPrompt = async () => {
    if (!mcp) return;
    try {
      if (window.desktop?.mcpCopyPrompt) {
        await window.desktop.mcpCopyPrompt();
      } else {
        await navigator.clipboard.writeText(
          `请先调用 goods-workspace MCP 的 get_listing_guide、list_templates 和 get_template_spec 分析平台模板与字段要求，收集并整理商品资料后，调用 import_paths / upsert_product 入库自检，最后通过 save_to_draft 保存至目标店铺草稿箱。`,
        );
      }
      setPromptCopied(true);
      if (promptTimerRef.current !== null) window.clearTimeout(promptTimerRef.current);
      promptTimerRef.current = window.setTimeout(() => setPromptCopied(false), 1800);
    } catch {
      /* ignore clipboard error */
    }
  };
  const bitReady = !!bitStatus?.available;
  const bitChromeCount = (bitStatus?.profiles || []).filter((p) => p.cdpSupported).length;
  const bitTotalCount = bitStatus?.profiles?.length || 0;
  const browserText = checkingBrowser
    ? '正在检测…'
    : !browserStatus
      ? '还没检测过浏览器扩展连接'
      : BROWSER_TEXT[state!];
  const updateText =
    updateState?.status === 'available' && updateState.release
      ? `发现新版本 ${updateState.release.version}`
      : updateState?.status === 'downloading'
        ? `正在下载 ${Math.round(updateState.received / 1024 / 1024)} MB`
        : updateState?.status === 'ready'
          ? '新版本已下载，可以安装'
          : updateState?.status === 'error'
            ? '检查更新失败，重试一次或直接下载安装包'
            : '当前已是最新版';

  return (
    <section className="settings" aria-label="设置">
      <div className="page-heading">
        <div>
          <h1>设置</h1>
          <p>管理浏览器连接、运行环境、模型配置、本机资料与软件版本</p>
        </div>
      </div>

      <div className="settings-sections">
        <div className="settings-section">
          <h2 className="settings-section-title">连接与环境</h2>
          <article className="settings-card settings-group-card">
            <div className="settings-row">
              <span className="settings-icon" aria-hidden="true">
                <span
                  className={`breath ${
                    checkingBrowser ? 'wait' : bitReady ? 'on' : bitStatus ? 'warn' : 'off'
                  }`}
                />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>比特浏览器直连（默认）</h3>
                  <span
                    className={`settings-badge ${
                      checkingBrowser ? 'info' : bitReady ? 'ok' : bitStatus ? 'warn' : 'neutral'
                    }`}
                  >
                    {checkingBrowser
                      ? '检测中'
                      : bitReady
                        ? `已连接 · ${bitChromeCount} 个 Chrome 窗口`
                        : bitStatus
                          ? '未启动'
                          : '未检测'}
                  </span>
                </div>
                <p className={bitReady ? '' : 'quiet-note'}>
                  {checkingBrowser
                    ? '正在检测本机比特浏览器接口…'
                    : bitReady
                      ? `免装浏览器扩展，支持多店物理隔离与后台静默并发上新（共读取 ${bitTotalCount} 个窗口，其中 ${bitChromeCount} 个支持 CDP）`
                      : bitStatus?.message ||
                        '请先启动本机比特浏览器客户端，再在「店铺管理」绑定各店铺对应的 Chrome 窗口'}
                </p>
                {bitStatus?.apiUrl ? (
                  <p className="settings-meta-mono">本机接口 {bitStatus.apiUrl} · CDP 免扩展通道</p>
                ) : null}
              </div>
              <div className="settings-actions">
                {onManageBrowsers ? (
                  <button className="button" onClick={onManageBrowsers} type="button">
                    <Globe size={15} strokeWidth={1.75} aria-hidden="true" />
                    浏览器管理
                  </button>
                ) : null}
                <button
                  className="button"
                  onClick={onCheckBrowser}
                  disabled={checkingBrowser}
                  type="button"
                >
                  <RefreshCw size={15} strokeWidth={1.75} aria-hidden="true" />
                  {checkingBrowser ? '检测中…' : '重新检测'}
                </button>
              </div>
            </div>

            <div className="settings-row">
              <span className="settings-icon" aria-hidden="true">
                <span
                  className={`breath ${
                    checkingBrowser ? 'wait' : ready ? 'on' : state ? 'warn' : 'off'
                  }`}
                />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>系统浏览器扩展（兼容模式）</h3>
                  <span
                    className={`settings-badge ${
                      checkingBrowser ? 'info' : ready ? 'ok' : state ? 'neutral' : 'neutral'
                    }`}
                  >
                    {checkingBrowser ? '检测中' : ready ? '已连接' : '可选备用'}
                  </span>
                </div>
                <p className="quiet-note">
                  仅未绑定比特窗口的老店铺使用；如全部店铺已使用比特浏览器，无需安装扩展。
                  {!ready && state ? `（${browserText}）` : ''}
                </p>
                {browserStatus?.serviceVersion || browserStatus?.extensionVersion ? (
                  <p className="settings-meta-mono">
                    本机服务 {browserStatus?.serviceVersion || '未知'} · 插件{' '}
                    {browserStatus?.extensionVersion || '未知'}
                  </p>
                ) : null}
              </div>
              <div className="settings-actions">
                <button className="button" onClick={onBrowserSetup} type="button">
                  <Globe size={15} strokeWidth={1.75} aria-hidden="true" />
                  连接教程
                </button>
              </div>
            </div>

            <EnvCheckCard embedded />

            <div className="settings-row settings-row-stack">
              <div className="settings-row-main">
                <span className="settings-icon" aria-hidden="true">
                  <Plug size={16} strokeWidth={1.75} />
                </span>
                <div className="settings-copy">
                  <div className="settings-title-line">
                    <h3>MCP 通道</h3>
                    <span
                      className={`settings-badge ${
                        mcp?.error ? 'warn' : mcp?.running ? 'ok' : 'neutral'
                      }`}
                    >
                      {mcp?.error
                        ? '启动受阻'
                        : mcp?.running
                          ? `运行中 · ${mcp.toolCount} 个工具`
                          : '未开启'}
                    </span>
                  </div>
                  <p className={mcpError || mcp?.error ? 'mcp-error-note' : 'quiet-note'}>
                    {mcpError ||
                      mcp?.error ||
                      '通用本机 MCP 协议通道：让外部 Agent 自动发现并分析平台模板、收集整理商品资料，并借用软件通道保存草稿'}
                  </p>
                  {mcp?.running ? (
                    <p className="settings-meta-mono">{mcp.url} · Bearer 鉴权 · 仅保存草稿箱</p>
                  ) : null}
                </div>
                <div className="settings-actions">
                  {mcp?.running ? (
                    <>
                      <button
                        className="button"
                        onClick={() => void copyMcpConfig()}
                        disabled={mcpBusy}
                        type="button"
                      >
                        {mcpCopied ? (
                          <Check size={14} strokeWidth={2} aria-hidden="true" />
                        ) : (
                          <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        {mcpCopied ? '已复制配置' : '复制配置'}
                      </button>
                      <button
                        className="button"
                        onClick={() => setMcpShowConfig((v) => !v)}
                        disabled={mcpBusy}
                        type="button"
                      >
                        {mcpShowConfig ? '收起详情' : '接入详情'}
                      </button>
                    </>
                  ) : (
                    <button
                      className="button primary"
                      onClick={() => void toggleMcp()}
                      disabled={mcpBusy}
                      type="button"
                    >
                      {mcpBusy ? '处理中…' : '开启通道'}
                    </button>
                  )}
                </div>
              </div>
              {mcp?.running && mcpShowConfig ? (
                <div className="mcp-config-drawer">
                  <div className="mcp-config-steps">
                    <span>1. 将下方 JSON 粘贴到任意支持 MCP 的 Agent 客户端</span>
                    <span>
                      2. Agent 自动调用 <code>list_templates</code> / <code>get_template_spec</code>{' '}
                      分析模板并整理商品资料
                    </span>
                    <span>
                      3. 调用 <code>import_paths</code> / <code>upsert_product</code> 入库自检，再由{' '}
                      <code>save_to_draft</code> 保存草稿
                    </span>
                  </div>
                  <pre className="mcp-config-code">{mcpConfigJson}</pre>
                  <div className="mcp-drawer-foot">
                    <div className="mcp-drawer-actions">
                      <button
                        className="button"
                        onClick={() => void copyMcpPrompt()}
                        disabled={mcpBusy}
                        type="button"
                      >
                        {promptCopied ? (
                          <Check size={14} strokeWidth={2} aria-hidden="true" />
                        ) : (
                          <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        {promptCopied ? '已复制指南' : '复制 Agent 指南'}
                      </button>
                      <button
                        className="button"
                        onClick={() => void rotateMcpToken()}
                        disabled={mcpBusy}
                        type="button"
                        title="重新生成 Bearer 访问密钥"
                      >
                        <KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />
                        重置密钥
                      </button>
                    </div>
                    <button
                      className="button mcp-stop-btn"
                      onClick={() => void toggleMcp()}
                      disabled={mcpBusy}
                      type="button"
                    >
                      {mcpBusy ? '处理中…' : '停用通道'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="settings-row">
              <span className="settings-icon" aria-hidden="true">
                <SlidersHorizontal size={16} strokeWidth={1.75} />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>多店并发上新上限</h3>
                  <span className="settings-badge ok">同时 {maxConcurrentShops} 家店</span>
                </div>
                <p className="quiet-note">
                  仅对已绑定独立比特浏览器窗口的店铺生效：不同店铺后台静默并行，同一店铺内部仍严格串行防风控。16G
                  内存建议 3～5 家，32G 内存可开至 8～10 家。
                </p>
              </div>
              <div className="settings-actions">
                <select
                  aria-label="最大并发店铺数"
                  value={maxConcurrentShops}
                  disabled={concurrencySaving}
                  onChange={(e) => void updateConcurrency(Number(e.target.value))}
                >
                  {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                    <option key={n} value={n}>
                      最多 {n} 家并发
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="settings-row">
              <span className="settings-icon" aria-hidden="true">
                <FlaskConical size={16} strokeWidth={1.75} />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>隔离测试</h3>
                </div>
                <p className="quiet-note">
                  在临时目录离线验证模板解析、导出再导入、资料库锁及真店联调校验
                </p>
              </div>
              <div className="settings-actions">
                <button className="button" onClick={onOpenSandbox} type="button">
                  打开隔离测试
                </button>
              </div>
            </div>
          </article>
        </div>

        <div className="settings-section">
          <h2 className="settings-section-title">工作台与数据</h2>
          <article className="settings-card settings-group-card">
            <div className="settings-row">
              <span className="settings-icon" aria-hidden="true">
                <SlidersHorizontal size={16} strokeWidth={1.75} />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>新类目自适配 Agent</h3>
                </div>
                <p className="quiet-note">
                  仅在遇到未适配新类目或平台属性改版时自动介入，沉淀本地类目规则后零 AI 消耗直接执行
                </p>
              </div>
              <div className="settings-actions">
                <button className="button" onClick={onAgentSettings} type="button">
                  管理模型与规则
                </button>
              </div>
            </div>

            {onAiImageSettings ? (
              <div className="settings-row">
                <span className="settings-icon" aria-hidden="true">
                  <Sparkles size={16} strokeWidth={1.75} />
                </span>
                <div className="settings-copy">
                  <div className="settings-title-line">
                    <h3>AI 生图平台</h3>
                  </div>
                  <p className="quiet-note">
                    配置 OpenAI 兼容、Gemini / Nano Banana、火山即梦、通义万相等生图渠道与密钥
                  </p>
                </div>
                <div className="settings-actions">
                  <button className="button" onClick={onAiImageSettings} type="button">
                    配置生图平台
                  </button>
                </div>
              </div>
            ) : null}

            <div className="settings-support-collapsible">
              <div
                className="settings-row settings-support-row settings-support-toggle"
                role="button"
                tabIndex={0}
                aria-expanded={adaptOpen}
                onClick={() => setAdaptOpen((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setAdaptOpen((v) => !v);
                  }
                }}
              >
                <span className="settings-icon" aria-hidden="true">
                  <FileSpreadsheet size={16} strokeWidth={1.75} />
                </span>
                <div className="settings-copy">
                  <div className="settings-title-line">
                    <h3>类目自动适配与专属标准 Excel</h3>
                    <span className="settings-badge neutral">
                      已缓存 {adaptProfiles.length} 个类目
                    </span>
                  </div>
                  <p className="quiet-note">
                    自动读取拼多多 / 抖店店铺真实类目必填项与合法选项，Agent
                    补齐后一键导出该店专属可导入 Excel 素材
                  </p>
                </div>
                <div className="settings-actions">
                  <button
                    className="button"
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAdaptOpen((v) => !v);
                    }}
                  >
                    {adaptOpen ? '收起' : '展开适配'}
                    <ChevronDown
                      size={14}
                      strokeWidth={1.75}
                      className={`settings-support-chevron ${adaptOpen ? 'is-open' : ''}`}
                    />
                  </button>
                </div>
              </div>

              {adaptOpen ? (
                <div className="cat-adapt-panel">
                  <div className="cat-adapt-form">
                    <select
                      value={selectedAdaptShopId}
                      onChange={(e) => setAdaptShopId(e.target.value)}
                      disabled={adaptBusy || !adaptableShops.length}
                    >
                      {adaptableShops.length ? (
                        adaptableShops.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}（{s.platform === 'douyin' ? '抖店' : '拼多多'}）
                          </option>
                        ))
                      ) : (
                        <option value="">请先添加拼多多或抖店店铺</option>
                      )}
                    </select>
                    <input
                      type="text"
                      placeholder="目标类目（如：T恤 / 居家日用）"
                      value={adaptCategory}
                      onChange={(e) => setAdaptCategory(e.target.value)}
                      disabled={adaptBusy}
                    />
                    <input
                      type="text"
                      placeholder="示例标题（选填，供 Agent 推断属性）"
                      value={adaptSampleTitle}
                      onChange={(e) => setAdaptSampleTitle(e.target.value)}
                      disabled={adaptBusy}
                    />
                    <button
                      type="button"
                      className="button primary"
                      disabled={adaptBusy || !adaptableShops.length}
                      onClick={() => void handleProbeAndAdaptCategory()}
                    >
                      {adaptBusy ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <Radar size={14} strokeWidth={1.75} />
                      )}
                      {adaptBusy ? '探测适配中…' : '探测并适配'}
                    </button>
                  </div>

                  {adaptError ? (
                    <div className="error-message" role="alert">
                      {adaptError}
                    </div>
                  ) : null}
                  {adaptMessage ? (
                    <p className="agent-feedback" role="status">
                      {adaptMessage}
                    </p>
                  ) : null}

                  {adaptProfiles.length > 0 ? (
                    <div className="cat-adapt-list">
                      {adaptProfiles.map((prof) => {
                        const reqCount = prof.properties.filter((p) => p.required).length;
                        return (
                          <div key={prof.id} className="cat-adapt-item">
                            <div className="cat-adapt-meta">
                              <strong>{prof.categoryPath}</strong>
                              <span>
                                {prof.shopName || prof.platform} · 必填 {reqCount} 项 / 共{' '}
                                {prof.properties.length} 项 · 运费模板{' '}
                                {prof.freightTemplates.length} 个
                              </span>
                            </div>
                            <div className="button-group">
                              <button
                                type="button"
                                className="button"
                                onClick={() => void handleExportAdaptedTemplate(prof.id)}
                              >
                                <Download size={13} strokeWidth={1.75} />
                                导出专属 Excel
                              </button>
                              <button
                                type="button"
                                className="icon-button"
                                title="删除该缓存档案"
                                aria-label="删除该缓存档案"
                                onClick={() => void handleDeleteAdaptedProfile(prof.id)}
                              >
                                <Trash2 size={14} strokeWidth={1.75} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="quiet-note" style={{ margin: 0 }}>
                      暂无已适配类目档案。输入目标类目点「探测并适配」即可自动抓取后台规则并导出该店专属上传模板。
                    </p>
                  )}
                </div>
              ) : null}
            </div>

            {onOpenDiagnostic ? (
              <div className="settings-row">
                <span className="settings-icon" aria-hidden="true">
                  <Send size={16} strokeWidth={1.75} />
                </span>
                <div className="settings-copy">
                  <div className="settings-title-line">
                    <h3>脱敏诊断包（类目适配反馈）</h3>
                    <span className="settings-badge neutral">不静默上传</span>
                  </div>
                  <p className="quiet-note">
                    遇到无法自动适配的新类目或平台新规则时，可明文预览并一键上报或导出脱敏 JSON
                    供统一发新版修复
                  </p>
                </div>
                <div className="settings-actions">
                  <button className="button" type="button" onClick={() => onOpenDiagnostic()}>
                    上报 / 导出诊断包
                  </button>
                </div>
              </div>
            ) : null}

            <div className="settings-row">
              <span className="settings-icon" aria-hidden="true">
                <FolderOpen size={16} strokeWidth={1.75} />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>本机资料</h3>
                  <span className={`settings-badge ${encryptionAvailable ? 'ok' : 'warn'}`}>
                    {encryptionAvailable ? '系统钥匙串已加密' : '未启用加密存储'}
                  </span>
                </div>
                <p className="quiet-note">
                  商品资料、店铺凭据与执行记录均保存在本机目录，不经过外部服务器
                </p>
              </div>
              <div className="settings-actions">
                <button className="button" onClick={onDataFolder} type="button">
                  打开资料目录
                </button>
              </div>
            </div>
          </article>
        </div>

        <div className="settings-section">
          <h2 className="settings-section-title">关于与支持</h2>
          <article className="settings-card settings-group-card">
            <div className="settings-row">
              <span className="settings-icon" aria-hidden="true">
                <Download size={16} strokeWidth={1.75} />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>软件更新</h3>
                  {version ? <code className="settings-version-tag">v{version}</code> : null}
                  {updateState?.status === 'available' ? (
                    <span className="settings-badge info">有新版本</span>
                  ) : null}
                </div>
                <p className={updateState?.status === 'available' ? '' : 'quiet-note'}>
                  {updateText}
                </p>
              </div>
              <div className="settings-actions">
                <button className="button" onClick={onUpdates} type="button">
                  查看版本与更新
                </button>
              </div>
            </div>

            <div className="settings-row settings-about-row">
              <span className="settings-about-mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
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
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>电商批量上架助手</h3>
                  <span className="settings-license-tag">Apache-2.0</span>
                </div>
                <p className="quiet-note">
                  本机运行，资料不出电脑 · 基于 Apache-2.0
                  开源协议，个人与企业均可免费商用及自行适配类目；二次分发须保留协议与 NOTICE
                  注明原项目出处。如需代做特定类目 / 店铺适配（收费服务），可通过项目仓库或 README
                  联系方式沟通。
                </p>
              </div>
              <div className="settings-actions">
                <button
                  className="button"
                  onClick={() => void window.desktop.openRepository()}
                  type="button"
                  title="github.com/XXm222/ecommerce-batch-listing"
                >
                  <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
                  项目仓库
                </button>
              </div>
            </div>

            <div className={`settings-support-collapsible ${coffeeOpen ? 'is-open' : ''}`}>
              <div
                className="settings-row settings-support-row settings-support-toggle"
                role="button"
                tabIndex={0}
                aria-expanded={coffeeOpen}
                onClick={() => setCoffeeOpen((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setCoffeeOpen((v) => !v);
                  }
                }}
              >
                <span className="settings-icon" aria-hidden="true">
                  <Coffee size={16} strokeWidth={1.75} />
                </span>
                <div className="settings-copy">
                  <div className="settings-title-line">
                    <h3>请作者喝杯咖啡</h3>
                    <span className="settings-badge neutral">自愿赞赏</span>
                  </div>
                  <p className="quiet-note">
                    {coffeeOpen
                      ? '如果本工具帮你省下了做图、整理规格和逐店铺货的时间，欢迎去 GitHub 点个 Star，也可以打开支付宝扫一扫请作者喝杯咖啡。'
                      : '支持项目持续维护与适配更多平台和类目（点击展开）'}
                  </p>
                </div>
                <div className="settings-actions">
                  <button
                    className="button"
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCoffeeOpen((v) => !v);
                    }}
                    aria-expanded={coffeeOpen}
                  >
                    {coffeeOpen ? '收起' : '展开赞赏'}
                    <ChevronDown
                      size={14}
                      strokeWidth={1.75}
                      className={`settings-support-chevron ${coffeeOpen ? 'is-open' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>

              {coffeeOpen ? (
                <div className="settings-support-panel">
                  <div className="settings-support-panel-copy">
                    <p className="quiet-note">
                      打开支付宝扫一扫即可赞赏，完全自愿。每一份支持都会用于持续维护与适配更多电商平台和类目。
                    </p>
                    <p className="settings-meta-mono">点击右侧赞赏码可查看大图 · 感谢支持</p>
                  </div>
                  <button
                    className="settings-coffee-thumb"
                    onClick={() => setCoffeeQrOpen(true)}
                    type="button"
                    aria-label="放大查看支付宝赞赏码"
                    title="点击放大查看支付宝赞赏码"
                  >
                    <img src={alipayCoffeeQr} alt="支付宝赞赏码 · 请作者喝杯咖啡" />
                  </button>
                </div>
              ) : null}
            </div>
          </article>
        </div>
      </div>

      {coffeeQrOpen ? (
        <div
          className="settings-qr-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="支付宝赞赏码"
          onClick={() => setCoffeeQrOpen(false)}
        >
          <div className="settings-qr-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="settings-qr-dialog-head">
              <div>
                <strong>请作者喝杯咖啡</strong>
                <p className="quiet-note">打开支付宝扫一扫（完全自愿，感谢支持开源维护）</p>
              </div>
              <button
                className="button"
                type="button"
                onClick={() => setCoffeeQrOpen(false)}
                aria-label="关闭赞赏码"
              >
                <X size={15} strokeWidth={1.75} aria-hidden="true" />
                关闭
              </button>
            </div>
            <img
              className="settings-qr-dialog-img"
              src={alipayCoffeeQr}
              alt="支付宝赞赏码 · 请作者喝杯咖啡"
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}
